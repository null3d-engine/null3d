# D-498: Low draws with MSAA on phones that keep the samples in tile memory

Status: replaced by [D-556](D-556-fxaa-below-ultra.md), which draws Low, Medium and High with FXAA on every device. The engine's choice of MSAA at Low, and the switch to FXAA in the middle of a run, are gone. One part stays built: the copy of the scene's depth follows the blended objects drawn that read it. The measurements below still hold.

Summary: A phone or tablet with full WebGPU and transient attachments takes MSAA at Low, where other devices take FXAA, while its frames keep the scene in one render pass. On a Galaxy S25, a Pixel 9 and a Pixel 10, MSAA changed a frame's GPU time by -0.3 to +0.6 ms in the phone town. In a scene that is all edges, it added 0.7 to 1.8 ms. It keeps thin lines that FXAA breaks into dots. Once a frame copies its scene in the middle, Low takes FXAA for the rest of the run: on a Pixel 9, MSAA cost the Creek showcase 17 to 20 ms a frame.

## Question

Low is the preset that phones start at, and it smooths with FXAA. FXAA has one sample per pixel, so it cannot restore a line that the sample missed. Stair treads, railings and wires broke on phones even at the whole render scale. Can a phone whose GPU keeps MSAA's samples in tile memory afford MSAA at Low?

## Rule

Low takes MSAA on a kind of device where it looks better and its GPU cost in S4, the phone town, is small. S1 fills the picture with the edges of small boxes, so it shows a high cost. Where no run can time the cost, the device keeps FXAA.

The plan named no limit for a small cost before the runs. The largest S4 cost, 0.56 ms, is 3% of a frame at 60 fps.

## Data

GPU time per frame in ms, the median of the rounds, on WebGPU at Low with the governor off:

| Phone | Scene | FXAA | MSAA | Difference | Spread between rounds, FXAA and MSAA |
| --- | --- | ---: | ---: | ---: | --- |
| Galaxy S25, Adreno 830 | S4 at a pixel ratio of 1 | 9.83 | 9.50 | -0.33 | 0.13 and 0.07 |
| | S4 at 1.5 | 15.07 | 15.63 | +0.56 | 0.13 and 0.52 |
| | S1 | 20.77 | 22.22 | +1.44 | 0.07 and 0.07 |
| Pixel 9, Mali-G715 | S4 at 1 | 5.70 | 5.77 | +0.07 | 0.46 and 0.39 |
| | S4 at 1.5 | 8.52 | 8.59 | +0.07 | 0.33 and 0.20 |
| | S1 | 13.86 | 15.66 | +1.80 | 0.85 and 0.66 |
| Pixel 10, PowerVR D-Series | S4 at 1 | 9.57 | 9.63 | +0.07 | 0.13 and 0.13 |
| | S4 at 1.5 | 15.99 | 16.45 | +0.46 | 0.00 and 0.13 |
| | S1 | 26.98 | 27.72 | +0.74 | 0.29 and 0.13 |

How the data was produced: `bun run devices:cloud --plan antialias` at commit 04433561e, on BrowserStack Automate with Chrome 152.0.7977.54. The bench harness also reported each page's mode and device report, which changed no drawing.

Each page warmed up for 10 s and measured 10 s. The S25 ran 4 rounds, and the Pixels ran 2. A later session added a third round for both S4 sizes on the Pixel 9, and for S4 at 1 on the Pixel 10.

The runs are `20261222-094650`, `-102506`, `-104000`, `-105019` and `-105348-antialias`. All 84 pages passed, and all reported transient attachments.

What the figures do not show:

- The S4 differences on the Pixel 9, and at a ratio of 1 on the Pixel 10, are smaller than the spread between rounds.
- The S25's screen ran at 30 Hz, so its GPU may have run at a lowered clock. Its times compare the modes, and do not give the phone's best.
- WebGL2 gave no GPU time on the S25 and the Pixel 9, and did not run on the Pixel 10. MSAA held the frame rate of FXAA in each WebGL2 page.
- The counter of GPU texture sizes grew by 28 bytes per pixel with MSAA. It does not tell whether transient targets took real memory.

## Look

MSAA looks better. In S4 at a ratio of 1, a street lamp's post is about a pixel wide. FXAA breaks it into dots, and on the S25 the bright lamp head is gone. MSAA draws a more joined line and keeps the head.

FXAA also smears small windows on the roofs into streaks. Large edges look smooth in both.

## Decision

- **A phone or tablet on full WebGPU with transient attachments takes MSAA at every preset.** The presets from Medium up have it already, so only Low changes. The lowest quality tier keeps the mode of its preset.
- **Every other device keeps the preset's mode.** Phones on WebGL2 and in compatibility mode draw Low with FXAA. A phone without transient attachments draws with FXAA at every preset ([D-450](D-450-mobile-fxaa-without-transient-attachments.md)).
- **The page's `antialias` option and the `?aa=` switch win** over this choice.
- **A shader recording runs Low with MSAA too, on WebGPU.** A desktop draws Low with FXAA. Without that run, a narrowed build could lack the shader that a masked material's cut edge takes on a phone.

Rejected:

- **MSAA at Low on every phone.** WebGL2 gives no way to ask for tile memory and no GPU time on these phones, and compatibility mode with MSAA loses HDR color.
- **FXAA with a guide to `antialias: 'msaa'`.** Every page with thin geometry would show the breaks first, for a saving under 1 ms in the town.

## Low leaves MSAA once the frame copies its scene

The phone town copies nothing in the middle of its frames. Creek does: its water lets light through and reads the scene's depth, and its clouds read the depth too. Each of these makes the frame copy its scene between the opaque objects and the later work, so the camera's scene draws in two render passes. The scene's targets leave tile memory between them, MSAA's samples with them, and the multisampled color resolves twice.

On a Pixel 9 (Mali-G715) in Chrome, Creek at Low on WebGPU, with the garden grown, on its still route, in one session, loads taking turns:

| Load | Mode drawn | GPU time per frame, ms | Frames a second |
| --- | --- | ---: | ---: |
| MSAA forced on, as this record first chose | MSAA | 75.5, 75.4, 78.6 | 12.6, 12.7, 12.1 |
| The engine's choice with the rule below | FXAA | 58.0, 58.7, 58.4 | 16.5, 15.9, 16.3 |

The run is `20261223-050536-creek-cost`, `bun run devices:cloud --only bspixel9-chrome --plan creek-cost`. The phone town at Low, in the same session with the engine's choice, drew with MSAA at 8.8 ms a frame.

Earlier loads in the same plan split the cost. MSAA off took Creek from 76 to 58 ms. Without the plants MSAA cost 6 ms, and without the water 13.6 ms, so the leaves' edges and the split pass each take a share. The leaves' coverage math itself cost under 2 ms: a plain cut in its place took 74.4 ms.

The owner ruled that Low uses MSAA only where it stays cheap, and FXAA elsewhere, decided by what the frame does and never by the GPU's name.

Rule:

- **Where the engine chose MSAA for a phone or tablet, Low draws with FXAA from the first frame whose compiled render graph stores the multisampled scene color between render passes.** The graph marks that color transient while it stays in one render pass; a copy of the scene in the middle of the frame takes the mark away. The copy draws while an object that lets light through draws, a blended object whose material reads the scene's depth draws, a decal draws, or particles fade near the surfaces behind them. A material that no object takes makes no copy: the copy of the scene's depth follows the blended objects drawn, as the copy of the color already did. The frame graph keeps the answer from its last compile, so the per-frame check reads a flag, and the move to FXAA lands before the next frame culls, so its draw tables and pipelines take the new mode, and no pipeline is built twice.
- **The choice holds for the rest of the run.** A scene whose copies come and go would otherwise build every pipeline again at each change.
- **The presets from Medium up keep MSAA**, as before. The page's `antialias` option and the `?aa=` switch still win.
- `engine.quality.antialias` says which mode the frames draw with.

Creek's clouds split the pass alone: they are a blended material that reads the scene's depth, so the frame copies that depth for them whether or not the water draws.

The leaves get no condition of their own. Creek takes FXAA by its copies alone, and a scene with cut leaves and no copy keeps MSAA, so its leaves keep their edges. No run has timed such a scene on a phone.

Rejected:

- **A condition by the GPU's name.** Hard rule 14 forbids it, and the split pass costs on every tile-based GPU.
- **Switching back to MSAA when the copies stop.** Each switch rebuilds the scene's pipelines.

## Consequences

[D-556](D-556-fxaa-below-ultra.md) removed the first two parts, which chose MSAA at Low and left it in the middle of a run. The other parts stay.

- Removed: `packages/engine/src/quality/chooser.ts` made the choice in `antialiasChoice`, and `packages/engine/src/page/engine.ts` passed it with the page's settings, with `msaaUntilSceneCopy` when the engine chose it.
- Removed: `packages/engine/src/sketch/runner.ts` moved Low to FXAA in `watchSceneCopy`, from the core's `sceneSamplesLeaveTiles` (`FrameGraph::scene_samples_leave_tiles` in `crates/null3d-render/src/frame_graph.rs`).
- The builders turn the copy of the scene's depth on from the blended buckets that read it (`SortedLayout::reads_scene_depth` in `crates/null3d-render/src/sorted.rs`), in place of every live material that reads it. Every such live material still takes the bind groups, whose blank texel a draw before the copy binds.
- `packages/cli/src/shader-record.js` lists the runs of a recording in `recordSwitches`, which the demos' own list uses too.
- `tests/image/quality.spec.ts` starts a page as a phone and reads the mode that it draws with.
