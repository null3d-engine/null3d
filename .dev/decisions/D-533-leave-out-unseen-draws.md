# D-533: Leave out the draws of the buckets a view does not see

Status: Built: on the WebGPU indirect path each view's bundle leaves out the buckets that a CPU
test finds outside its frustum, and a view records its bundle again in the frame where the buckets
it sees change. The direct path leaves out every bucket whose count is 0. The setting
`leave_out_unseen` is true by default, and `?unseen=off` keeps a draw of every bucket for a
comparison. Task: #931, empty draws.

Summary: A WebGPU view's bundle named every bucket in the layout, also a bucket with no copy in that
view, so most draws drew no instance. On Island, 75 per cent of the indirect path's draws and 73
per cent of the compat path's draws had no instance. Leaving the unseen buckets out cuts Island's
draws from 4,857 to 1,218 a frame and Creek's from 1,147 to 422, and changes no pixel.

## Question

May a view's WebGPU draw bundle leave out the buckets that hold no copy in its view? How does the
engine tell which buckets a view sees, and lose no object in the frame of a camera cut?

## Rule

- A picture drawn with the setting and one drawn without it differ in no pixel, on WebGPU, on the
  compat path and on WebGL2.
- The first frame after a camera cut draws every object, as a held view does.
- The draws a frame sends fall on the indirect path and rise on no path.
- The CPU test that picks the buckets adds no time to a frame that a run can measure above its
  noise.

## Data

Each run loaded one demo at Low with `bench` at 480 by 900 pixels in Chrome for Testing, on an
Apple M3 Max, one page at a time. Draws a frame is the median of the four windows' median
`drawCalls`. The empty share counts draws whose instance count is 0, over snapshots taken at least
12 s apart after the page loaded. Both sides ran at a load of 3.3 to 3.4.

| Measure | `?unseen=off` | Default | Device and browser |
| --- | --- | --- | --- |
| Island, WebGPU indirect, draws a frame | 4,857 | 1,218 | M3 Max, Chrome for Testing |
| Island, WebGPU indirect, draws with 0 instances | 75% | 9% | same |
| Island, WebGPU compat, draws a frame | 6,258 | 1,217 | same |
| Island, WebGPU compat, draws with 0 instances | 73% | 8% | same |
| Island, direct path, draws a frame | 1,128 | 1,118 | same |
| Island, WebGL2, draws a frame | 1,650 | 1,637 | same |
| Creek, WebGPU indirect, draws a frame | 1,147 | 422 | same |
| Creek, WebGPU indirect, draws with 0 instances | 76% | 31% | same |
| Creek, WebGPU compat, draws a frame | 1,147 | 414 | same |
| Creek, WebGPU compat, draws with 0 instances | 77% | 31% | same |
| Creek, direct path, draws a frame | 300 | 301 | same |
| Creek, WebGL2, draws a frame | 418 | 421 | same |

| Measure at the same load | `?unseen=off` | Default | Device and browser |
| --- | --- | --- | --- |
| Island, WebGPU indirect, presented frames a second | 56.8 | 57.2 | M3 Max, Chrome for Testing |
| Island, WebGPU indirect, record time (ms) | 3.14 | 3.55 | same |
| Island, WebGPU compat, presented frames a second | 46.4 | 57.5 | same |
| Island, WebGPU compat, record time (ms) | 3.45 | 3.45 | same |
| Island, WebGL2, presented frames a second | 53.1 | 55.2 | same |
| Island, WebGL2, record time (ms) | 0.56 | 0.54 | same |
| Creek, WebGPU indirect, presented frames a second | 46.3 | 44.4 | same |
| Creek, WebGPU indirect, record time (ms) | 0.92 | 1.06 | same |
| Creek, WebGPU compat, presented frames a second | 48.6 | 45.8 | same |
| Creek, WebGPU compat, record time (ms) | 0.75 | 0.97 | same |
| Creek, WebGL2, presented frames a second | 50.7 | 50.1 | same |
| Creek, WebGL2, record time (ms) | 0.22 | 0.21 | same |

Record time is the sketch thread's record phase. Its four windows in one Island run spread by up to
1 ms as the camera moves, and the change moves it by 0.00 to 0.41 ms. A first default run at a
load of 13.5 read the same indirect draw counts and each record time within 0.3 ms.

A bucket of more than 64 sources, a bucket whose count the GPU writes and a bucket that a staged
level watch reads stay in every view's bundle. These buckets make the empty draws that remain.

How the data was produced: `bun run --cwd tests test zz-draws2.spec.ts --project=chrome-real-gpu
--workers=1 --retries=0` ran a temporary spec. Each test loaded `/examples/index.html?demo=island`
or `demo=creek` with `preset=low&bench` at 480 by 900 pixels. The paths were WebGPU indirect
(`gpu=webgpu&direct=off`), direct (`gpu=webgpu&direct=on`), compat (`gpu=compat`) and WebGL2
(`gpu=webgl2`).

Each run called `measure(13)` four times. The two sides differ in `&unseen=off` alone. Draws a
frame is the median of the four windows' median `drawCalls`. Presented frames and record time are
medians of the windows' means.

Draws with 0 instances comes from a temporary log of each draw's instance count. It read the
backend's draw call on the direct path and the indirect draw buffer's count on the indirect path.
The snapshots were taken at least 12 s apart after loading.

The runs are at commit 273023ead3 plus this change. The old side ran at a load of 3.4 and the
default side at 3.3. The unchanged WebGL2 paths read within 6 draws of each other between the two
sides.

## Look

The options draw the same picture. A held view of the objects sketch at 320 by 180 drew 0
different bytes of 230,400 with and without the setting on all three paths. A town of 105 meshes
with two shadow cascades drew 0 different bytes in the first frame after each of 9 camera cuts, and
0 in a later frame at each place, on all three paths. All 169 picture tests pass on the same
project.

## Decision

A view's WebGPU indirect bundle holds only the buckets that the view sees. The CPU tests the
sources of each bucket of at most 64 sources against the view's frustum, with the culling shader's
spheres and a small slack. The tests read the same frame's camera as the culling shader and the
level-copy count, so a bucket that gets a copy is always seen, also in the frame of a camera cut.
Larger buckets, feature-instance buckets and buckets that a staged level watch reads stay in every
bundle. A view records its bundles again in the same frame where the set of buckets it sees
changes, and records nothing while it stays the same.

The direct path skips every bucket whose CPU count is 0, not only a level bucket that the frame's
counts found idle. Island and Creek draw their single-level buckets in every view, so their direct
counts did not fall in these runs. The rule holds for a scene with many buckets of one level.

A bundle per grid cell would also leave out empty draws ([D-160](D-160-draw-bundles-per-cell.md)).
This rule reads the same frustum test as the copy count, so it needs no cell and no second walk of
the sources.

## Consequences

- `gpu_driven/seen.rs` holds the CPU test's sets: the sources to test, the buckets that every
  view sees, and each view's set from this frame and from its bundle.
- `copies.rs` counts the sources of a copy view through a callback, so the copy count and the
  seen test share one frustum test and one sphere rule.
- `opaque.rs` leaves out of a seen bundle any bucket outside the view's set, and of a direct pass
  any bucket of count 0.
- Shadow views test the casters against their own cascade's frustum. The camera views share one
  test of the sources, which gives each view its own set.
- `RendererConfig.leave_out_unseen` reaches the renderer through `init_engine`.
  `CoreDevice.leaveOutUnseen` in `page/limits.ts` carries it, and the `?unseen=off` switch turns it
  off. The page draws the same picture either way.
- `World::drawing_all()` in the renderer tests keeps every bucket in each bundle for a test that
  needs the old draw list. `crates/null3d-render/tests/seen_buckets.rs` checks a town of 150
  houses, 80 camera cuts, two cameras and two cascades.
- The memory accounting counts the per-view bitsets.
- `docs/guides/performance.md`, `docs/concepts/culling.md` and `docs/guides/testing.md` describe
  the rule and the switch.
