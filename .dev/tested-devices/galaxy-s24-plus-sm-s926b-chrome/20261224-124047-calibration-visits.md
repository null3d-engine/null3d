Plans: calibration-visits 2026-12-24, at `179595eca` of the branch that makes the calibration the default on the web. TestMu sessions in runs 20261224-124047 and 20261224-124256, each a first visit and its repeat.

Result: every load passed, in Chrome on WebGPU. Creek, at a target of 60 fps.

The table gives the time in frames longer than 100 ms, from the first frame to the calibration's end, from a log that the page wrote of every frame's time.

| Visit | Frames over 100 ms (s) | Longest frame (ms) | Preset |
| --- | --- | --- | --- |
| First 1 | 4.18 | 2693 | Low |
| First 2 | 4.22 | 2702 | Low |
| Repeat 1 | 0 | 83 | Low |
| Repeat 2 | 0 | 0 | Low |

On main, the same scene's first visits gave 4.14, 4.15, 4.32 and 4.58 s. The longest frame of each first visit, about 2.7 s, is a freeze that main has too. Each first visit held Low, and no frame built ahead or built a fade. The changes after `179595eca` did not run on this phone: the hold of the builds ahead after a stall, WebGL2's probe, the fades at a calibration's switch, and the rule that measures a round again when a build shared it.
