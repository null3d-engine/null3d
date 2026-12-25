Plans: calibration-visits 2026-12-24, at `93bf43b0c` of the branch that makes the calibration the default on the web. One TestMu session, run 20261224-154959: a first visit, then a second first visit under its own storage key. The second finds the compiled shaders that the first left, as a browser with a warm shader cache does.

Result: both loads passed, in Safari on WebGPU. Creek, at a target of 30 fps.

The table gives the time in frames longer than 100 ms, from the first frame to the calibration's end, from a log that the page wrote of every frame's time. The first frame is its time from the start of the load. The probe is the longest wait that the probe for a build stall read before the first frame.

| Visit | First frame (s) | Probe (ms) | Frames over 100 ms (s) | Longest frame (ms) | Low (fps) | Medium (fps) | Preset | Unfinished |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| First | 15.7 | 8873 | 13.71 | 6120 | 56.1 | 30.6 | Medium | yes |
| Warmed first | 2.5 | 51 | 1.23 | 1063 | 50.6 | 24.5, 25.0 | Low | no |

The warmed first visit built one preset ahead at a time, and no frame over 100 ms came after the calibration began. Its two long frames, of 165 ms and 1063 ms, came before it, while the first frames waited for the scene's own pipelines, 8 of them fades of the scene's level hand-overs. The two frames of about 0.9 s, each of which built one fade pipeline in Low's rounds at `5c46a670b`, are gone.

The cold first visit found a stall with the probe, so it built each preset at its switch. Medium's switch took 935 ms and built 2 pipelines. The switch to High then started with 3.1 s left, built 23 pipelines in frames of 188 ms and 2962 ms, and the time ran out before any round of High.

The round recorded 0 pipelines for Medium's switch. A stall holds the pipelines that the frames of the other presets ask for, and the thread that draws counts each as started when a frame first asks for it, so a switch that builds it adds no start. The estimate then had no time for each pipeline, took Medium's switch of 935 ms for High, and let High's switch start. At 468 ms for each pipeline, High's 23 would have taken about 10.8 s.

Before the calibration began, the cold visit built 24 pipelines of the scene's level hand-overs in the background, at 4.8 s and 6.4 s from the first frame. Frames of 692 ms and 6120 ms followed. Main at `bcb0c2369`, in run 20261224-150252, built the same 24 at 7.0 s and 7.9 s from its first frame, which came at 20.6 s, and its cold visit had one frame over 100 ms, of 215 ms.
