# D-426: Texture load progress reports a rate, an estimate and a stall

Status: decided and built. The two texture stages of `onProgress` report the rate, estimate, upload texel bytes and waiting texture, and a stage with no progress for 30 seconds marks the wait as stalled. A running stage reports once a second while work remains, and the page warns when no report arrives for 30 seconds. Task: software-load.

Summary: A page could not tell a progressing texture load from a stalled one. The counts moved in bursts and then went quiet. The texture stages now carry a rate, an estimate, upload texel bytes and the waiting texture, and a heartbeat reports once a second. A stage with no progress for 30 seconds marks the wait stalled, and the page warns when reports stop.

## Question

A software start can decode and upload hundreds of compressed textures over many seconds. Its `texture-decode` and `texture-upload` counts rise in bursts, and a slow frame can leave them still for longer than a loader looks patient. Which figures show that a load progresses, how long it needs, and which texture holds it? The answer must add no stage that every host must learn.

## Rule

- The reporter's callback gains an optional fourth argument of figures. The figures reach the page through the existing `asset-progress` message, `createEngine`'s `onProgress`, and `swapScene`'s `onProgress`. No stage is added.
- `perSecond` is the textures that a stage finished each second, from the oldest sample of at most six recent reports.
- `etaSeconds` is the remaining known work divided by `perSecond`. It is absent while the stage has no rate, moves at no rate, or has finished.
- `texelBytesDone` and `texelBytesTotal` belong to `texture-upload`: the texel bytes that the GPU holds, out of the bytes of the textures that decoded so far. The total grows as decodes land.
- `current` names the texture that a stage waits for now. The decode stage names its oldest in-flight load, and the upload stage its first pending texture. It holds a stable `address`, the `seconds` waited, and `stalled`.
- A load's `address` is the file's resolved address, or `<gltf> image 3` for the image at index 3 of a glTF file that embeds its bytes.
- `stalled` is true when a stage's finished count has not moved for 30 seconds.
- A running stage reports once a second while work remains, even when its counts hold still. The wait and the stall flag then reach the page.
- The page warns in the console when it hears no texture report for 30 seconds. It ignores a hidden document, and it stops at residency or when the engine stops.
- The frame poll walks the pending textures in an array and compacts it in place, so it allocates nothing.

## Data

| Figure | Value | Reason |
| --- | --- | --- |
| Heartbeat | 1 second | A loader shows a wait in seconds without asking for more messages than a bar needs |
| Stall period | 30 seconds | Longer than a slow frame or a large transcode, and short enough for a loading screen to help |
| Rate samples | 6 at most, compared over at least 400 ms | Six reports smooth a burst, and the least span stops a rate from one sample |
| Page warning | 30 seconds without a report | The same period as the stage stall, measured on the page's own clock |

A software start of about 395 KTX2 files on a 4-vCPU machine draws frames that take seconds. The upload stage then advances a few textures per frame, and its counts alone cannot show whether the next frame will move them. The software-load work targets residency within 8 minutes at 1280x720, and an upload span of at most 10 seconds after the setup.

## Look

The options look the same. The figures are numbers and text for a loader, and no device draws any picture differently.

## Decision

1. **Figures on the existing stages.** A texture report carries the rate, estimate, texel bytes and the waiting texture. A page that shows only `done` and `total` ignores them.
2. **A count, not a timer, sets the stall.** The stall period starts at the last count that moved. An `expect` alone does not end it, because starting a load proves nothing about its progress.
3. **A heartbeat while work remains.** The stage reports each second until every load decoded or failed and every texture reached the GPU. A stalled stage therefore keeps its wait visible.
4. **A page-side watchdog.** A page that hears no report at all warns, which names a thread that stopped rather than a texture that uploads slowly. The stage's own stall names the texture.
5. **Stable labels.** A file's address names a texture. A glTF file that embeds an image names the image's place in the file, because the bytes have no address of their own.

The rejected options:

- **A new `texture-progress` stage.** The figures describe work that `texture-decode` and `texture-upload` already count. A third stage would make every host handle a load twice, and the counts would still need the same figures.
- **One message for each texture.** A start can decode hundreds at once. The coalesced counts, with one name for the oldest wait, show the useful part without hundreds of messages a second.
- **An estimate from the start's elapsed time.** The first files differ from the rest in size, and a software renderer's frames vary by seconds. A sample ring follows the recent rate instead.
- **Reports only when a count moves.** A stalled stage sends nothing, which is the fault the page cannot see. The heartbeat sends the wait.
- **A page poll of the engine's texture state.** It adds work each frame, and the page cannot see which texture the sketch thread waits for.
- **A per-texture time limit that fails the load.** A large texture legitimately takes longer than a small one. The stall is a report, not a failure, and the engine keeps loading.

## Consequences

- `packages/engine/src/shared/texture-progress.ts` holds the constants and figure types. `scene/texture-progress.ts` holds the counts, sample ring and heartbeat. `scene/assets.ts` and `scene/gltf.ts` pass an address for each load.
- `workers/protocol.ts`, `workers/sketch-worker.ts` and `page/engine.ts` carry the figures. `page/texture-watch.ts` holds the page-side warning.
- `StartupProgress` gains optional `perSecond`, `etaSeconds`, `texelBytesDone`, `texelBytesTotal` and `current`, and `TextureProgressCurrent` is exported. The API snapshot changes.
- The engine pages, the loading-screen guide, the texture page and the develop skill's references state the figures and the stall. The page warning and the stage stall use the same 30-second period.
- The report allocates a small object only when it sends, about once a second while a load runs. The frame poll allocates nothing.
