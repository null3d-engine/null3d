# D-440: Texture priority and progressive mip upload

Status: decided and built. A load takes a `priority`, and a progressive first map that holds back one to three mip levels. The core orders uploads by group, first map before full chain, priority and arrival. The first frame draws the reduced chains, the full chains follow, and `engine.resident(group, { full: true })` and `engine.texturesResident` mean full detail.

Summary: On the 438-texture page, the first frame drew every first-view map from a reduced chain. A progressive load downloaded each file once. The full chains arrived later, and the fully resident picture matched a run that uploaded every map whole. The queue and progressive uploads are tested in Rust, and the page in the browser on both GPU paths and in the production build.

## Question

The first frame waits for the first view's texels, but a full-resolution chain of a large texture takes many frames of the upload budget. The game asks to show a reduced level of detail sooner, and to order the essential textures ahead of the rest. The page wants the reverse of the queue's arrival order, and a signal for when full detail has arrived, separate from the first maps.

## Rule

- The core orders the upload queue on insertion by four keys. They are the texture's residency group, its first map before a hidden full chain, the load's `priority` with higher first, and arrival. No frame sorts the queue.
- A progressive texture's first map uploads a chain without its largest `holdBackLevels` levels. A hidden full-chain texture uploads behind it and swaps in as a memory reload does. It reads the data already held, never a second download.
- A first map and its full chain are one download and one decode. An image's reduced copy is made while the load runs, never in a frame.
- The first-map count leaves hidden full chains out. So the first frame and `engine.resident(group)` do not wait for detail. The full count includes them, and `engine.texturesResident` and `engine.resident(group, { full: true })` wait for every full chain.
- A progressive data texture keeps its engine-memory copy until the full chain swaps in. The copy is freed after the swap, unless the device keeps recovery copies.
- After the setup, and outside hold mode, a later group's load waits for earlier groups. It waits until no earlier group has a load that runs or a first map that uploads. So the peak engine memory follows the largest group, not the whole scene.

## Data

The test is `tests/image/texture-progressive.spec.ts` on `tests/pages/texture-groups.ts`. The scene has 438 textures, 60 in the first view's group, each 64 x 64 texels. Its upload budget takes about 64 KiB a frame. The page runs the same scene with progressive upload off, with `holdBackLevels: 1`, and with `holdBackLevels: 2`. A hash of the final capture compares the pictures.

| Measure | WebGPU | WebGL2 |
| --- | --- | --- |
| First frame: first-view maps drawn from reduced chains | 60 of 60 | 60 of 60 |
| `holdBackLevels: 1`: levels held at the first frame, per first-view texture | 1 | 1 |
| `holdBackLevels: 2`: levels held at the first frame, per first-view texture | 2 | 2 |
| File requests for the whole scene, each file once | 438 of 438 | 438 of 438 |
| Full chains later than the first maps, and first maps later than the full chains | yes | yes |
| The final picture equals a run without progressive | yes | yes |

The Rust tests in `crates/null3d-render/src/textures.rs` show the queue order and the reduced chain. They show that it reads past the held levels, and that the hidden full chain waits a frame. So the first drawn frame shows the reduced chain. They also show the swap, and the copy freed after it. The residency tests in `packages/engine/src/scene/residency.test.ts` show the engine-memory gate. A later group's load waits while an earlier group loads or uploads, and goes when it is idle. The runner tests show the two counts per group.

## Look

The first frame draws a chain at level `holdBackLevels` for every first-view texture. It is a little softer than the full picture, and the page chooses this to draw sooner. The full chain swaps in with no change to the draw tables other than the layer. The fully resident picture is the same as without progressive.

## Decision

The queue's key is `(group, first map or full chain, priority high first, arrival)`. A texture's group or priority moves it in the queue at once. The first view's first maps therefore upload before every later group and every full chain.

Progressive upload is a load option. `loadTexture`, `loadGltf` and every texture made in code take `progressive` and `holdBackLevels`, from 1 to 3. An image's first map is a resize of the decoded image, made once during the load. A KTX2 or data texture's first map reads the levels past the held ones. The hidden full chain later reads the same engine-memory copy whole.

The core makes two waiting counts per group: the textures whose first map waits, and those whose full chain is not up. The first-frame hold and upload-only frames read the first count. `engine.resident(group)` reads it too. `engine.resident(group, { full: true })`, `engine.texturesResident` and the textures-resident mark read the second. The upload-done mark stays at the first view's first maps.

A progressive hold is not a budget drop. The store keeps the held levels in a field of their own, and the budget's drop and restore candidates skip a texture that holds them. So `texture.droppedLevels` and `quality.textureMemory` keep counting the budget's drops alone, and the budget neither restores a hold nor truncates or reloads the shared copy while the first map and the full chain read it.

A hidden full chain waits until its first map uploaded in an earlier frame. So the frame that follows a first map's landing draws the reduced chain. It swaps in the frame after it uploads.

After the setup, a later group's load waits for the earlier groups' loads and first-map uploads before it reads files. The gate does not apply to the setup's loads or to hold mode, where waiting for frames would deadlock.

The growJobs fault: the job-worker growth check read the sketch clock's fraction from fields each frame, which allocates a number object on some browsers. The clock keeps whole milliseconds now, and the check compares whole numbers.

Rejected:

- Reusing the memory budget's skip path for the first map. It deletes the largest levels from the engine's copy, so the full chain could come only from a second download.
- Counting the hidden full chain in the first-map count. The first frame would then wait for full detail.
- Letting the hidden full chain upload in the frame that its first map lands. The swap then happens before the first drawn frame, and the first frame draws full detail.
- Uploading a PNG or JPEG whole, as the first design allowed. The page's 438-texture acceptance is made of PNGs, so its first frame could not draw reduced chains.
- A separate reload path for progressive textures. The budget's hidden texture and swap already give one.

## Consequences

- Public: `priority`, `progressive` and `holdBackLevels` in `TextureOptions`; `priority` in `LoadGroupOptions`, and `progressive` and `holdBackLevels` in `LoadGltfOptions`; `ResidentOptions.full`; `engine.resident(group, { full: true })` on the page and in the sketch. `texture.heldBackLevels` gives the levels that the first map leaves out. `texture.droppedLevels` keeps its meaning of the memory budget's drops.
- Unchanged: `engine.resident(group)` and the upload-done mark mean first maps; `engine.texturesResident` and the textures-resident mark now mean full chains everywhere.
- The core: `Source::ReducedData` reads the kept levels past the held ones. A hidden texture's source owns the copy. `set_progressive` moves the visible texture to the smaller array and links the hidden chain. The store keeps two counts per group, and the queue orders by the key.
- Docs: [Page API: createEngine](../../docs/api/engine.md#residency-groups) and [Textures](../../docs/api/textures.md) hold the rules. The skill's quick reference names the options and the full wait.
- The Creek showcase loads its garden after the first frame with `progressive: true`, so each model that stands shows its reduced map sooner.
