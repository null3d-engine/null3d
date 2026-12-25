Plans: calibration-visits 2026-12-24, at `85eaa24de` of the branch that makes the calibration the default on the web, against main at `91b4d792f`, on the same calibration page of Creek. Four TestMu sessions: run 20261224-213954, a cold first visit of the branch; run 20261224-214409, a cold first visit and then a repeat visit of the branch; run 20261224-214203, a cold first visit of main; and run 20261224-220316, a second first visit of main.

Result: all loads passed, in Safari on WebGPU. Creek, at a target of 30 fps.

The table gives times from the start of the load, from a log that the page wrote of every frame's time. Quiet from is the end of the last frame over 100 ms before the visit's end.

| Visit | First frame (s) | Quiet from (s) | Longest frame after the first (ms) | Frames over 100 ms (s) | Preset |
| --- | --- | --- | --- | --- | --- |
| Branch cold 1 | 32.4 | 35.6 | 775 | 0.90 | Low |
| Branch cold 2 | 28.3 | 31.6 | 681 | 1.04 | Medium |
| Branch repeat | 7.1 | - | 63 | - | Medium |
| Main cold | 23.5 | 45.0 | 7998 | 12.25 | Medium |

The branch shows the scene 5 to 9 s later than main, and its play is smooth 9 to 13 s sooner. Main's 8 s freeze after the first frame does not happen on the branch. The models start to download while the first frame waits, at 15.3 s and 11.3 s, where main starts them at 23.5 s, after its first frame. The plants' 12 pipelines build inside that wait, in 6.3 to 6.9 s of compiles that no visible frame shows.

The first cold visit ended at Low: Medium's round measured 26 fps, under the line of 27 fps. The second ended at Medium at 29.5 fps, after a switch of 920 ms that built 2 pipelines. The repeat visit started at the stored Medium, ran no calibration round and tried no High.

The submit log shows that the first frame that draws the whole scene, 309 to 319 draws, takes 4.1 to 4.8 s of GPU time, with no build running. On the branch that frame comes after the wait ends, so it delays the first frame and freezes nothing that the player sees. Main pays the same cost in two parts: 2.4 s at its first frame of 87 draws, and 2.4 s at the first frame that draws the plants, after its freeze.

Main's second first visit, run 20261224-220316, showed its first frame at 8.4 s, was quiet from 15.9 s and had a longest frame of 260 ms. Its caches were warm from the visit before, so it is no cold visit and the table leaves it out.
