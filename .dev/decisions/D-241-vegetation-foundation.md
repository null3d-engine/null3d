# D-241: The vegetation's frame budgets

Status: decided by the owner. The four cloud devices' measured frames set each preset's ceiling, and the vegetation's own GPU time takes at most 5, 12, 49.0 and 62.5 ms from Low to Ultra on the Apple devices. A ceiling for the Tab A9 Plus's High and Ultra rows is owed. Tasks: M3-V1 to M3-V17.

Summary: Creek and the forest demo, measured on four cloud devices, set each preset's frame ceiling. The vegetation's own GPU time takes at most 5, 12, 49.0 and 62.5 ms from Low to Ultra on the Apple devices, and the wind's budget is one tenth of it. A later vegetation task must keep each demo within its device, path and preset ceiling.

## Question

What frame may each preset take, and what may the vegetation cost within it?

## Rule

A dressed Creek and forest stay within the measured frame interval of the same preset, device and path. The vegetation's own GPU time stays within 5, 12, 49.0 and 62.5 ms on the Apple devices from Low to Ultra. A preset that falls to a lower one at the same page fails.

## The four devices' figures, and the budgets they set

M3-V1 measured Creek and the forest demo on four cloud devices. They are the iPhone 17, the iPad
Pro 13 2025, the Galaxy S24 and the Galaxy Tab A9 Plus. The Galaxy S25 measured Creek's WebGPU path
in a run of its own. Each page fixed its GPU path and its preset.
It also set the quality governor's target at 1 frame a second, so the render scale stayed at 1. The
figures are in [tested devices](../tested-devices.md#vegetation-on-the-five-cloud-devices).
Three rules shape them.

- WebGL2 and compatibility mode cap the preset at Medium ([the chooser](../../packages/engine/src/quality/chooser.ts)).
  So High and Ultra ran on core WebGPU only.
- Creek at Low on WebGPU stalls an Apple device's page after its first frame
  ([Driver bug reports](../driver-bugs.md)). Creek therefore has WebGL2 figures on the iPhone and
  the iPad, and no WebGPU figure there. The Galaxy S25 draws Creek on core WebGPU at every preset,
  and the owner ruled that this phone stands in for the S24 class.
- The Galaxy Tab A9 Plus reports no compatibility mode. Its compatibility pages were skipped.

**Frame time.** The figures below are the frame interval in milliseconds. They are the ceiling that
every vegetation task must keep the demo within, at the same device, path and preset.

| Demo and preset | iPhone 17 | iPad Pro 13 | Galaxy S24 | Tab A9 Plus |
| --- | --- | --- | --- | --- |
| Creek Low, WebGL2 | 15.7 | 30.8 | 33.3 (30 Hz display) | 1,268.5 |
| Creek Medium, WebGL2 | 43.9 | 90.8 | 33.3 (30 Hz display) | no frame in 5.5 s |
| Forest Low, WebGPU | 15.6 | 15.6 | no WebGPU | no WebGPU |
| Forest Low, compatibility | 15.6 | 15.6 | no WebGPU | no compatibility mode |
| Forest Low, WebGL2 | 15.5 | 15.5 | 33.3 (30 Hz display) | 385.2 |
| Forest Medium, WebGPU | 62.1 | 54.8 | no WebGPU | no WebGPU |
| Forest Medium, WebGL2 | 60.6 | 46.6 | 33.3 (30 Hz display) | 1,820.8 |
| Forest High, WebGPU | 62.5 | 67.1 | no WebGPU | no WebGPU |
| Forest Ultra, WebGPU | 99.0 | 71.1 | no WebGPU | no WebGPU |

**Two cells that a later reader must read carefully.** The iPad's Creek Low cell reads 30.8 ms, and
the milestone head `fcafb9cd7` reads 31.06 ms on it with no wind reader in the scene at all
([the head's run](../tested-devices/ipad-pro-13-safari/20261101-091901-vegetation.md)). The cell is
therefore at or just over its own ceiling before any wind work. A later miss of a fraction of a
millisecond there is the scene's, and it is not the wind's.

These forest cells come from a scene with no wind reader. The vegetation branch's own forest rows
at Medium and above read 9 to 19 per cent over them. The forest was not measured at `fcafb9cd7` on
the same rows, so whether the wind's share sits inside those ceilings is open. It needs that head
run before anyone reads those rows as the wind's cost or as headroom.

**Creek on WebGPU.** The Galaxy S25 draws Creek on core WebGPU, which the Apple devices cannot. The
owner ruled that this phone stands in for the S24 class, whose own device has no WebGPU adapter and
no WebGL2 GPU timer. The figures come from one run of the plan.

| Preset | Frame ms | GPU ms | Busiest pass | Its ms | Triangles | Draws |
| --- | --- | --- | --- | --- | --- | --- |
| Low | 33.3 | 26.28 | opaque | 20.38 | 1,524,500 | 182 |
| Medium | 166.6 | 149.88 | opaque | 141.16 | 4,387,400 | 174 |
| High | 208.3 | 213.61 | ambient occlusion 1 | 164.72 | 6,798,700 | 288 |
| Ultra | 499.8 | 468.19 | ambient occlusion 1 | 279.38 | 11,100,000 | 303 |

**The S25-class Ultra ceiling is 511 ms.** The owner ruled that a class ceiling includes the wind's
share, because a ceiling is a measured frame and the wind is part of the frame that a page draws.
This cell is therefore the only ceiling here that is not a measured frame alone: it is the run's
499.8 ms plus the wind's modelled 11.08 ms, which doubles the measured 5.243 ms of the volume's 40
steps and adds the advection and projection floor, because the 30 Hz display owes two field cycles
a frame. The table above keeps the measured 499.8 ms as the run gives it. D-283 records the ruling
and the two alternatives that the owner declined.

The pages ran from a worktree at `6a0a3215f`, and its engine build was made from that commit's
sources. The engine's start check accepted the build on the device. Chrome on Android reports no
WebGL2 GPU timer, so this phone gives no WebGL2 figure. Its WebGPU times come from the GPU's timer.
The display ran at 30 Hz, and every frame interval except Low is longer than that cap. So those
frames are the device's own. The run files are [the S25's](../tested-devices/galaxy-s25-sm-s931b-chrome/20261029-200013-vegetation.md)
and, for the earlier whole-frame figures, [its 27 October run](../tested-devices/galaxy-s25-sm-s931b-chrome/20261027-002402-vegetation.md).

**GPU time per pass.** Only the WebGPU path times its passes. Forest Low spends 6.6 to 6.9 ms of
GPU time on the iPad and the iPhone. That is 7 render passes, and the first is a copy. Forest
Medium spends 45.4 ms on the iPad, High 58.3 ms and Ultra 63.2 ms. The last render pass takes most
of it at High and Ultra, because it draws the far cards. WebGL2 on a phone offers no timer, so its
rows give the CPU time of the busiest thread instead.

Creek on the S25 spends most of each frame in one pass. At Low the opaque pass takes 20.38 ms of the
whole 26.28, and at Medium 141.16 of 149.88. High and Ultra turn on ambient occlusion, which splits
the depth prepass from the opaque pass. The prepass takes 45.74 and 182.19 ms there, and the pass
that draws with ambient occlusion 164.72 and 279.38. The two shadow cascades and the copies stay
under 3 ms at every preset.

**Triangles.** Forest Low draws 3.5 to 13.8 million triangles, depending on the path. Medium draws
23 to 111 million, High 61.6 to 297.1 million, and Ultra 29.0 to 107.5 million. Each preset picks
its own levels, so High draws more than Ultra on both Apple devices.

**Memory.** Creek at Low takes 60.8 MiB of GPU textures on the iPhone and 120.6 MiB on the iPad. At
Medium it takes 163.9 and 537.5 MiB. Forest Low on WebGPU takes 30.9 to 57.4 MiB of textures and
34.4 MiB of buffers, and its WebAssembly memory grows to 328.8 MiB. At Ultra it reaches 864 MiB.

**The budgets that every later V task takes, by preset.** The frame figures come from measured
rows above. The vegetation's own GPU time keeps room beside the scene. A later task states
its budget per preset from this table.

| Preset | Frame ceiling, iPhone 17 and iPad Pro 13 | Frame ceiling, S24 class | Frame ceiling, Tab A9 Plus | The vegetation's own GPU time, Apple |
| --- | --- | --- | --- | --- |
| Low | 15.5 to 30.8 | 33.3 | 1,268.5 | 5 |
| Medium | 43.9 to 90.8 | 166.6 | 1,820.8 | 12 |
| High | 62.5 to 67.1 | 208.3 | no row | 49.0 |
| Ultra | 71.1 to 99.0 | 499.8 | no row | 62.5 |

The S24's own frame interval reads 33.3 ms at Low and Medium, which is its display's cap rather
than its work. The class's Medium ceiling is the S25's, which is the only real figure there.

Two figures are owed by a device rather than left out by choice. No run gives Creek on WebGPU on
the iPhone or the iPad, because its Low page stalls there, which is a recorded driver fault
([Driver bug reports](../driver-bugs.md)). The Galaxy Tab A9 Plus has no High or Ultra row, because
those presets draw on core WebGPU only, and the tablet offered no WebGPU adapter when the table was
set. The tablet's own run reports the WebGPU tier at all four presets, so the reason no longer holds and a ceiling for its High and Ultra rows is owed; until then those figures have no
budget to compare. The rows still do not draw: Creek at High fails one custom material's pipeline
with E1404 and `VK_ERROR_UNKNOWN` on that device, on this build and on the commit before the reflection
landing ([Driver bug reports](../driver-bugs.md#adreno-619-a-pipeline-fails-to-build-with-vkerrorunknown-when-memory-runs-short)), so the ceiling waits on that fault.

- **Frame time:** the dressed Creek and forest must stay within the frame interval of the same
  preset, device and path. A preset that falls to a lower one at the same page fails.
- **The vegetation's own GPU time:** the time that a scene's plants and grass take on the GPU. It is
  at most 5 ms at Low and 12 ms at Medium on the Apple devices. These
  two are chosen allowances inside the measured draw; the forest's whole WebGPU draw takes 6.6 to
  6.9 ms at Low and 45.4 to 53.7 at Medium, both above the allowance beside them. At High and Ultra
  the figure is measured: the far cards' pass takes 43.5 to 49.0 and 49.2 to 62.5 ms, and each
  budget takes the larger Apple figure.
- **Memory:** the GPU textures must stay within the measured figures for the same demo and preset.

### M3-V7's cost per preset, on a Mac

M3-V7's look is a grove of grown oaks in the wind add-on's field, with the leaf and bark materials
swaying and the sun's shadows following. Its page is `tests/pages/vegetation-cost.html`, run with
the governor's target at one frame a second so the render scale stays at 1. The page and the grove's
four pictures no longer exist, so the figures below record a run that cannot be repeated. A Mac's Chrome drew
it at 1280 by 720 at each preset and path
([its run](../tested-devices/macbook-pro-m3-max-chrome/20261030-1700-vegetation-wind.md)). The
machine was shared and the load sat between 4 and 7, so a row within about a millisecond of its
neighbour is not a separate cost.

| GPU path | Preset drawn | Whole frame (ms) | Shadow cascades (ms) | Ambient occlusion (ms) | Draw calls |
| --- | --- | --- | --- | --- | --- |
| WebGPU | Low | 6.29 | 3.21 | 0 | 26 |
| WebGPU | Medium | 7.37 | 2.82 | 0 | 26 |
| WebGPU | High | 7.44 | 2.39 | 10.55 | 38 |
| WebGPU | Ultra | 6.55 | 2.13 | 6.39 | 42 |
| compatibility | Low | 6.46 | 3.28 | 0 | 26 |
| compatibility | Medium | 8.22 | 2.88 | 0 | 25 |
| WebGL2 | Low | 11.48 | no timer | no timer | 53 |
| WebGL2 | Medium | 15.40 | no timer | no timer | 56 |

These are whole-frame figures: they carry the ground, the sky and the final pass as well as the
plants. This record's 5, 12, 49.0 and 62.5 ms are the vegetation's own GPU time, which the benchmark isolates
with `bun run bench:gpu-check`. The frame stays under every preset's ceiling here, and the highest
reading, WebGL2 at Medium, is 15.4 ms against that preset's 43.9 to 90.8. The sway's distance grows
with the preset, so a heavier preset draws more of the grove: 26 calls a frame at Low and Medium on
WebGPU, 38 at High and 42 at Ultra. The number of plants is small next to Creek's valley, so these
are the look's cost on one screenful, not the dressed valley's.
