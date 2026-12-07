# D-425: Upload textures in frames that draw nothing

Status: decided and built. The sketch records frames that run the scene's resource commands without drawing while its textures still upload, on every device. The first frame that draws then holds every map. `?load-frames=on` and `?load-frames=off` force or stop it.

Summary: After the setup, a frame runs the scene's uploads and creations without drawing while its textures still upload. The engine resolves `engine.firstFrame` at the first frame that draws, so the first picture holds every map. The switches `?load-frames=on` and `?load-frames=off` force or stop it, and without a switch the engine keeps it on for every device.

## Question

The engine uploads each frame's share of the waiting textures inside a recorded frame, paced by the upload budget. On a software renderer a drawn frame takes seconds. The residency signal then advances a few textures per frame, and a large scene can spend minutes uploading. A frame that uploads and creates resources but draws nothing lets the uploads proceed as fast as the budget allows.

## Rule

- A load-only frame is a frame of play after the setup. Frames are not held, the preset check is not measuring, and residency is not signalled.
- A texture waits to upload. No pass reads the frame before, such as screen-space reflections or bounce light, and temporal anti-aliasing is off.
- No GPU pick waits, and no probe waits for a first capture or for one that a recapture asked for.
- A load-only frame runs every resource creation, upload, copy and mip generation. It runs no draw, dispatch or render bundle. The WebGPU first pass still draws.
- The core learns that a frame does not draw (`FrameInput::draws`). Work that a frame builder records once and then marks done stays pending on such a frame, and runs on the next frame that draws. This covers the physical sky's tables and panorama maps, shadow tiles, held skin poses, views drawn every few frames and the still camera's history ([D-449](D-449-loading-card-waits-for-settled-scene.md)).
- The sketch thread writes 0 to the frame parity's rest slot and the frame number to the parity's load-only slot. The thread that draws takes the frame, so the sketch keeps stepping, but the frame neither presents nor resolves `engine.firstFrame`.
- The switch `?load-frames=on|off` forces the behavior in development, or in a production build with URL switches. Without it the engine keeps load-only frames on for every device.
- A preset with screen-space reflections, bounce light or a waiting probe draws its upload frames, because those passes read the frame before. Such a scene keeps the old pace, and a smaller first view or a cheaper preset is the fix.

## Data

| Measure | `?load-frames=off` | `?load-frames=on` | Device and run |
| --- | --- | --- | --- |
| WebGPU: first drawn frame to residency | 7,571 ms over 18 frames | 39 ms over 2 frames | Headless Chromium 153 on SwiftShader, Apple M3 Max, 14 cores |
| WebGL2: first drawn frame to residency | 2,824 ms over 19 frames | 35 ms over 2 frames | The same |
| `load-frames.spec.ts` wall time, WebGPU | 14.0 s | 7.7 s | The same |
| `load-frames.spec.ts` wall time, WebGL2 | 4.5 s | 2.1 s | The same |

The scene is `tests/pages/texture-residency.html`, with its 4096 x 4096 map, two small maps and a 1 MiB per-frame upload budget. The spec is `tests/image/load-frames.spec.ts`. With the switch on, the first frame the page captures holds every map. The residency signal arrives within 39 ms of the first drawn frame.

With the switch off, the first captured frame shows the large map's base color. Residency follows after 18 or 19 drawn frames. The machine ran at a load average of about 9, with 53% of its memory free.

The run used Playwright's Chromium with SwiftShader on a 14-core Mac. It is not the 4-vCPU Linux SwiftShader runner, so it does not give that runner's timeout headroom. The same spec runs on that runner in CI, and its force-on and force-off cases set the switch in the page's address.

### Cloud guides

A BrowserStack Automate run measured both settings on a Windows 11 desktop and a Galaxy S25. The scene loads 120 KTX2 maps of the sample city on a wall of quads. A map that is not on the GPU draws magenta.

Each device ran 6 loads with the switch on and 6 with it off, in turns in the same session. "Fully textured" is the timing relation between `engine.texturesResident` and `engine.firstFrame`. The software image tests in CI cover the pixels.

| Device and GPU path | Switch | First drawn frame, median | All maps resident, median | Upload span, median | First minus resident, median | Fully textured |
| --- | --- | --- | --- | --- | --- | --- |
| Windows 11 Chrome, software WebGL2 | on | 53,155 ms | 52,616 ms | 1,107 ms | +550 ms | 6 of 6 |
| Windows 11 Chrome, software WebGL2 | off | 52,854 ms | 54,924 ms | 2,565 ms | -2,071 ms | 0 of 6 |
| Galaxy S25 Chrome, Adreno 830 WebGPU | on | 37,946 ms | 37,880 ms | 1,507 ms | +66 ms | 6 of 6 |
| Galaxy S25 Chrome, Adreno 830 WebGPU | off | 37,686 ms | 39,086 ms | 1,552 ms | -1,401 ms | 0 of 6 |

The cloud devices give no control of heat or clocks. Their absolute times include downloading the 120 KTX2 files through the tunnel.

Compare each setting with the other on the same device, not these seconds with the earlier SwiftShader measurement or with CI. BrowserStack has no Linux desktop, so its 4-vCPU Linux SwiftShader target is not measured here. This record claims no figure for it.

With the frames on, the first drawn frame already holds every map. The canvas shows the background behind the loading screen until the upload span ends.

That wait is about 1.4 s on the Galaxy S25 and about 2.1 s on the Windows software device. The switch-off run drew an incomplete picture for that time instead.

The upload span is shorter on the software device and about the same on the phone. The GPU uploaded at the same pace either way on the phone. On both kinds of device, the frames move the upload out of drawn frames.

The unit tests are in `packages/engine/src/sketch/runner.test.ts` for the gates and the slots. They also check the default. A device without the switch takes load-only frames, on a software renderer and on a real GPU.

`packages/engine/src/render/loop.test.ts` checks that `firstFrame` waits for a drawn frame. `packages/engine/src/render/scene-renderer.test.ts` checks the replay flag. Both backends' `backend.test.ts` check that creates and uploads run while draws, dispatches and bundles do not.

## Look

The two options draw the same picture once the uploads end. With the switch on, the first picture already holds every map. The frames before it clear the canvas to the background, which a loading screen covers; a page without an overlay sees the background. With it off, the first picture shows base colors and fills in over later frames.

## Decision

Take the load-only frame on every device, gated as the rule says. The first drawn frame is complete, and the uploads no longer wait behind drawn frames. The cloud guides show the gain on a real GPU as well as on a software renderer.

A preset that keeps a frame drawing uploads around drawn frames, as the rule says. A smaller first view or a cheaper preset is its fix.

The two signals take slots 65 and 66, the first numbers past the control block's table. The plan named 37 and 38. The running engine gives those to GPU picking's read counts, so a frame number there would read as a landed pick.

Rejected: reuse the picking slots. A pick's count and a frame number share no meaning, and a frame number is nonzero, so a pending pick would land at once.

Rejected: make every frame load-only while uploads wait. No frame would draw until the last texture arrived. A pass that reads the frame before, a still view's rest, a hold and a preset check all need drawn frames.

Rejected: skip the frame's render passes as well as its draws. Copies and mip generation inside a pass would be lost, and a later frame would find the resource unfinished.

Rejected: upload only in the setup's warm-up frames. A start need not run a warm-up, and its frames draw, which is the cost the feature removes.

## Consequences

- The control block has two more slots, and `SLOT_COUNT` is 67.
- `shared/control.ts` has `frameLoadsOnly`, `shared/slot.ts` has the two slots, and `page/switches.ts` has the switch. The switch travels to the sketch thread through `SketchWorkerInit`.
- `FrameReplay.replay` takes `draws`, and both GPU backends skip draws, dispatches and bundles only on a load-only frame.
- `render/loop.ts` presents no load-only frame and leaves `engine.firstFrame` for the first frame that draws. A load-only frame records no interval, marks the frame after it as a rest, and carries `loadOnly`, so the frame sums leave it out.
- The history gate covers temporal anti-aliasing from the frame that it turns on for, since that frame's record advances the jitter and history before the resolve builds. The pick gate reads `pickWaiting`, and the probe gate reads `probesWaiting`, which now includes a capture that a recapture asked for.
- The loading-screen, engine API, testing guide and backends concept pages, and the develop skill's performance reference, state the behavior.
- The texture residency test now asks for `?load-frames=off`, so it keeps testing the drawn-frame upload path on a software renderer.
- No frame allocates: the gate reads integers and properties, and the slot write is an atomic store.
