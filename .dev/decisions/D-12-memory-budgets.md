# D-12: Memory budgets per preset

Status: decided for the texture budgets of Low, Medium and High, and for the WebAssembly maximum. [D-553](D-553-fixed-limits.md) takes Ultra's texture budget away on desktops, and gives meshes, shadow maps and pixels limits too. Built: each preset applies its texture budget, and phones and tablets cap it at 1008 MiB ([D-69](D-69-texture-budget.md)). Every row of the iPad and the S24+ is measured; a 4 GB iPad is not. A tablet with 4 GB or less keeps its preset's budget and draws a smaller canvas ([D-550](D-550-small-tablets.md)). Task: M1-L3. Test: T-25.

Summary: Keep the texture budgets of 256, 512 and 1024 MiB on Low, Medium and High, and the 1024 MiB WebAssembly maximum. The iPad's tab died at 2016 MiB of GPU textures, so Low and Medium stay under half; the S24+ held 7296 MiB.

## Question

How much GPU texture memory may each quality preset plan for, and how large a WebAssembly memory maximum may it declare? Phone and tablet browsers close a tab that uses too much memory. The presets' values must keep a scene well below that point on the weakest device that each preset serves.

## Rule

Each preset's texture budget and WebAssembly maximum stay under half the lowest failure point measured on the weakest device that the preset serves. [D-04](D-04-memory-maximum.md) sets the default maximum at 1024 MiB, and lets a page ask for up to 4096 MiB.

## Data

The device runner's `tab-memory` plan grows one kind of memory in one tab, in steps of 32 MiB, until something gives. Each step allocates and fills its memory with data that does not compress, and waits until the GPU has taken it. After each step that lived, the page posts its progress to the dev server. So the run keeps the last step when the browser closes the tab. [Device sessions](../devices.md#the-tab-memory-plan) describes the plan.

The failure point of a growth is the step after the last that lived. Each growth ran once, alone, in a new page.

| Growth | iPad Pro 11-inch, Safari 26.6 | S24+, Chrome 154 | S24+, Brave, Shields on |
| --- | --- | --- | --- |
| GPU textures, WebGPU | 2016 MiB: tab closed | no WebGPU | no WebGPU |
| GPU buffers, WebGPU | 2528 MiB: tab closed | no WebGPU | no WebGPU |
| GPU textures, WebGL2 | 2528 MiB: tab closed | 7296 MiB: tab closed | 7808 MiB: tab closed |
| GPU buffers, WebGL2 | 2496 MiB: tab closed | 7616 MiB: tab closed | 7808 MiB: WebGL2 context lost |
| WebAssembly memory | 2592 MiB: tab closed | lived to the 4096 MiB cap | lived to the 4096 MiB cap |

The lowest failure point on each device:

- iPad: 2016 MiB of GPU textures, on WebGPU.
- S24+: 7296 MiB of GPU textures, on WebGL2 in Chrome.

Other findings:

- Each tab died within a minute of its first step: the iPad's in 9 to 11 s, and the S24+'s in 38 to 48 s. No growth got a refused allocation or a warning first. The browser closed the tab, or once lost the WebGL2 context.
- On the iPad, GPU textures and buffers on WebGL2 failed within 32 MiB of each other. So one limit on the tab's GPU memory seems to hold for both kinds.
- In a run one minute after a texture growth crashed the tab, the iPad's WebGPU buffer growth stopped at its 16th step, 512 MiB. The GPU never reported the step's work as done (`onSubmittedWorkDone`), and the tab stayed open. The GPU process may not have recovered from the crash. Run alone, the same growth lived to 2528 MiB, and the page answered at every step.
- Safari reloads the runner page after the first two tab crashes, but not after the third. So the iPad's WebAssembly and WebGPU buffer steps run alone, with someone at the iPad. [Device sessions](../devices.md#the-tab-memory-plan) says how the plan runs on the iPad.

How the data was produced: `bun tests/real-browsers.ts --plan tab-memory --allow-no-webgpu --android chrome`, run 20261002-184211-tab-memory. Then the same with `--android brave --shields on`, run 20261002-184858-tab-memory, and with `--lan ipad-safari`, run 20261002-185931-tab-memory. The iPad's WebAssembly step ran alone with `bun tests/real-browsers.ts --plan tab-memory --lan ipad-safari --attended --only tab-memory-wasm-1`, and its WebGPU buffer step the same way. The iPad is the one of D-04, whose RAM Safari does not report. The S24+ has 12 GB.

## Decision

**Texture budgets.** Keep the planned budgets: Low 256 MiB, Medium 512 MiB, High 1024 MiB and Ultra 2048 MiB. D-553 later took Ultra's away on desktops. Phones start at Low and tablets at Medium, and the preset check can lower a tablet to Low. The iPad is the weakest device measured, so it sets the limit for both presets: half its lowest point is 1008 MiB. Low uses a quarter of that, and Medium half. That leaves room for the scene's buffers, render targets and WebAssembly memory, which share the device's memory. On the S24+, every preset meets the rule (half of 7296 MiB is 3648 MiB).

High and Ultra start only on desktops, which T-25 did not measure. On the iPad, High's 1024 MiB is just over half its lowest point, and Ultra's 2048 MiB is past the point itself. A page can name either preset on a tablet.

**WebAssembly maximum.** Keep D-04's 1024 MiB on every preset. On the S24+, both browsers filled the cap of 4096 MiB, so the rule allows more than 2048 MiB there. The iPad lived to 2592 MiB and failed at 2624. Half of that is 1296 MiB, so 1024 MiB stays: the rule holds for Medium and Low there.

**GPU buffers.** This record sets no buffer budget; D-553 limits the memory of meshes. Run alone, the iPad's WebGPU buffers lived to 2528 MiB and failed at 2560, and the page answered at every step. So the stall at 512 MiB after a crash sets no limit.

**Shadow maps.** The shadow maps share the GPU memory that the texture budget plans for. M1-G6 set each preset's shadow cascades and map size (#215). They add 8 MiB on Low and 48 MiB on Medium, which fit well inside the room under 1008 MiB. "Each preset's memory" below gives the figures for every preset.

## How three.js handles it

three.js sets no memory budget. `renderer.info.memory` counts the geometries and textures that the renderer holds, but not their bytes. An app that runs out of memory on a phone learns of it when the browser closes the tab. null3D sets each preset's WebAssembly maximum, and plans its texture budget, from the failure points above. A scene that keeps within its preset then stays under half of what the weakest measured device survived. Each preset applies its texture budget ([D-69](D-69-texture-budget.md)).

## Consequences

- `memoryMaximumMiB` in `packages/engine/src/quality/presets.ts` is 1024 MiB on every preset, and `textureMemoryMiB` holds the budgets above.
- Phones and tablets cap the texture budget at 1008 MiB, under half the iPad's point, whatever preset a page names (`MOBILE_TEXTURE_MEMORY_MIB` in `quality/chooser.ts`). A page that sets `textureMemoryMiB` itself gets that value where it is lower (D-553).
- A 4 GB iPad, if one becomes available, runs the whole plan. D-04 left T-07 open for one, and it may fail at about half the iPad Pro's points.
- [Phones and tablets](../../docs/guides/phones.md#memory) gives the measured points.
- T-25 is closed with the failure points.

## Each preset's memory (M1-G6)

M1-G6 tuned the shadow settings of each preset ([D-417](D-417-preset-values.md)), and their shadow maps share the GPU memory that the texture budget plans for. The table gives each preset's planned GPU memory, and the WebAssembly maximum:

| Preset | Serves | Texture budget | Shadow maps | WebAssembly maximum | Under half the lowest point of its devices |
| --- | --- | --- | --- | --- | --- |
| Low | Phones, and tablets that the preset check lowers | 256 MiB | 8 MiB: 2 cascades of 1,024 texels | 1024 MiB | Yes: 268 of 1008 MiB on the iPad |
| Medium | Tablets | 512 MiB | 48 MiB: 3 cascades of 2,048 texels | 1024 MiB | Yes: 568 of 1008 MiB on the iPad |
| High | Desktops | 1024 MiB | 48 MiB | 1024 MiB | Not measured on desktops |
| Ultra | Desktops, when a page asks | None on desktops | 256 MiB: 4 cascades of 4,096 texels | 1024 MiB | Not measured on desktops |

The shadow atlas of spot and point lights holds `shadowTiles` tiles of `shadowTileSize` texels, 4 bytes each. It adds at most 4 MiB on Low, 8 MiB on Medium, 64 MiB on High and 96 MiB on Ultra. The last column counts it.

The WebAssembly column checks on both devices: the iPad lived to 2592 MiB, and the S24+ filled its 4096 MiB cap. Each preset applies its texture budget, and phones and tablets cap it at 1008 MiB: [D-69](D-69-texture-budget.md) gives how.
