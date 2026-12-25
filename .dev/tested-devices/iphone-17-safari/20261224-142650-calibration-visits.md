Plans: calibration-visits 2026-12-24, at `5c46a670b` of the branch that makes the calibration the default on the web. TestMu sessions in runs 20261224-142650, 20261224-142932 and 20261224-143155. The first and third are a first visit and its repeat. The second is a first visit, then a second first visit under its own storage key. That one finds the compiled shaders that the first left, as a browser with a warm shader cache does.

Result: every load passed, in Safari on WebGPU. Creek, at a target of 30 fps.

The table gives the time in frames longer than 100 ms, from the first frame to the calibration's end. It comes from a log that the page wrote of every frame's time. The probe is the longest wait that the probe for a build stall read before the first frame.

| Visit | Probe (ms) | Frames over 100 ms (s) | Longest frame (ms) | Low (fps) | Medium (fps) | Preset | Unfinished |
| --- | --- | --- | --- | --- | --- | --- | --- |
| First, session 1 | 10106 | 14.95 | 7879 | 60.1 | 35.1 | Medium | yes |
| Repeat, session 1 | none | 0.86 | 319 | none | none | Medium | no |
| First, session 2 | 10603 | 11.74 | 6907 | 48.4 | 27.3 | Medium | yes |
| Warmed first, session 2 | 67 | 5.14 | 1682 | 40.5 | 20.0 | Low | no |
| First, session 3 | 9991 | 12.29 | 7082 | 52.4 | 29.4 | Medium | yes |
| Repeat, session 3 | none | 6.86 | 4366 | none | none | Medium | yes |

Each cold first visit found a stall with the probe, built nothing ahead, and built each preset at its switch. Medium's switch took 0.89 to 1.02 s, and Medium held. In session 1 the switch to High then built for 3.5 s and 1.1 s. The time ran out before any round of High, so the freeze bought nothing.

The switch estimate took the longest switch so far, Medium's, while High builds 12 or more pipelines. Sessions 2 and 3 had less time left and did not start High.

The warmed first visit read 67 ms with the probe, so its builds ran ahead. Four frames built ahead, Medium twice and High twice. All four reached the thread that draws within 65 ms, before the first stall showed at the fourth. The frames over 100 ms were 1.68 s at that stall and 1.66 s at a frame that waited for its own scene pipelines.

Two frames of Low then took 0.94 s and 0.86 s. Each built one fade pipeline of the scene's level hand-overs. Low then read 40.5 fps and Medium 20.0 fps, and the visit went back to Low.

On main at `bcb0c2369`, in run 20261224-150252, one TestMu session made a cold first visit and a warmed first visit in the same way. The cold visit drew its first frame at 20.6 s from the start of the load, where the branch's cold visits drew theirs at 18.1 to 23.9 s, and it had one frame over 100 ms, of 215 ms. The warmed visit had one, of 466 ms, which built about 40 pipelines, the level hand-overs' fade pipelines among them. So the branch's two frames of about 0.9 s on the warmed visit are its own.
