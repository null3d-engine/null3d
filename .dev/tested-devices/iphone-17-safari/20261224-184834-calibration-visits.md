Plans: calibration-visits 2026-12-24, at `e998a6834` of the branch that makes the calibration the default on the web, where Creek marks its plants and its garden to hold the first frame back. Two TestMu sessions: run 20261224-184834, a cold first visit, and run 20261224-185028, a cold first visit and then a repeat visit.

Result: all three loads passed, in Safari on WebGPU. Creek, at a target of 30 fps.

The table gives times from the start of the load, from a log that the page wrote of every frame's time. Quiet from is the end of the last frame over 100 ms before the calibration's end. Main's figures come from its two cold first visits at `91b4d792f`, in runs 20261224-165814 and 20261224-170334.

| Visit | First frame (s) | Quiet from (s) | Longest frame after the first (ms) | Frames over 100 ms (s) | Preset |
| --- | --- | --- | --- | --- | --- |
| Cold 1 | 32.3 | 35.4 | 623 | 0.62 | Medium |
| Cold 2 | 28.3 | 31.4 | 587 | 0.92 | Medium |
| Repeat | 4.0 | 10.3 | 3230 | 4.95 | Medium |
| Main cold 1 | 23.5 | 52.2 | 8069 | 10.15 | Medium |
| Main cold 2 | 24.8 | 51.5 | 6519 | 10.99 | Medium |

Both cold visits found a stall with the probe, so the first frame waited for the marked work. In the first, the first frame's pipelines were built at 18.2 s, the 11 plant and garden models downloaded from 18.3 s to 19.2 s, and the plants' 13 builds ran from 24.0 s to 31.9 s. The builds could start only once the glTF code, the 360 KB KTX2 transcoder and the plants' material shader had arrived, and the transcoder took about 3 s through the cloud tunnel. The first frame showed at 32.3 s. In the second, the same steps ran from 12.3 s to 24.2 s. The thread that draws then waited 3.7 s for the GPU, from 24.6 s, before the first frame showed at 28.3 s. Nothing in the log built in that wait: the 12 plant pipelines of Medium and High that were asked for at 24.3 s were held for their switch.

In both cold visits Medium's switch recorded 2 pipelines in 809 ms and 833 ms, the time ran out at Medium, and High did not start. The repeat visit therefore calibrated again from Medium. It switched to High 0.8 s into the run, built High's 23 pipelines in one frame of 3230 ms, and went back to Medium when the time ran out.

A compile probe in the same session timed single pipelines from a cold cache: 741 ms for the first pipeline of a 116 KB plant module, 235 ms and 230 ms for two more pipelines of that module with other override constants, 526 ms for the module with the unused light kinds, probes and screen reflections cut out (85 KB), 265 ms for the 32 KB shadow module, and 242 ms for a second fresh copy of the 116 KB module.
