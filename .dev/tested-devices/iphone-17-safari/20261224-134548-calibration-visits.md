Plans: calibration-visits 2026-12-24, at `2da64c46e` of the branch that makes the calibration the default on the web. TestMu sessions in runs 20261224-134548, 20261224-134729 and 20261224-134939, each a first visit and its repeat.

Result: every load passed, in Safari on WebGPU. Creek, at a target of 30 fps.

The table gives the time in frames longer than 100 ms, from the first frame to the calibration's end, from a log that the page wrote of every frame's time. The probe is the longest wait that the probe for a build stall read before the first frame.

| Visit | Probe (ms) | Frames over 100 ms (s) | Longest frame (ms) | Switch to Medium (ms) | Preset |
| --- | --- | --- | --- | --- | --- |
| First 1 | 22 | 6.67 | 2088 | none | Low |
| First 2 | 13048 | 11.77 | 9155 | 1304 | Medium |
| First 3 | 9702 | 11.49 | 6937 | 1355 | Low |
| Repeat 1 | none | 0 | 0 | none | Low |
| Repeat 2 | none | 6.87 | 4851 | none | Medium |
| Repeat 3 | none | 0 | 0 | none | Low |

On main, the same scene's three first visits gave 10.24, 10.60 and 10.44 s, with the same freeze of about 7 to 9 s while the running preset's pipelines build. The second and third first visits found a stall with the probe, built nothing ahead, and built Medium at its switch, in a frame of about 1.1 s. Medium held in the second, and missed twice in the third, which went back to Low.

The first visit's Safari had kept the compiled shaders of the first frame, so the first frame built in about 1 s and the probe found no stall. The room reading found room, and the first frame built ahead held the frames for 1.69 s. A frame that the builds ahead had handed over then held 0.88 s, and two frames of Low, each of which built a fade pipeline of the scene's level hand-overs, held 1.75 and 2.09 s. Low's round then measured 19.8 fps, while those builds ran, so the visit stayed at Low and tried no Medium. Play at Low later drew about 27 fps. From `5c46a670b`, builds ahead stop handing pipelines over after a stall, and a round that a build shares measures again.

The runner loaded each repeat visit from another address than its first visit, so it found none of the notes that the first visit stored.
