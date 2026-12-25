Plans: calibration-visits 2026-12-24, at `179595eca` of the branch that makes the calibration the default on the web. BrowserStack sessions in runs 20261224-122729, 20261224-123320 and 20261224-123518, each a first visit and its repeat.

Result: every load passed, in Chrome on WebGPU. Creek, at a target of 60 fps.

The table gives the time in frames longer than 100 ms, from the first frame to the calibration's end, from a log that the page wrote of every frame's time. The probe is the longest wait that the probe for a build stall read before the first frame.

| Visit | Probe (ms) | Frames over 100 ms (s) | Longest frame (ms) | Preset |
| --- | --- | --- | --- | --- |
| First 1 | 152 | 0.84 | 365 | Low |
| First 2 | 130 | 0.97 | 426 | Low |
| First 3 | 130 | 1.00 | 402 | Low |
| Repeat 1 | none | 0.14 | 136 | Low |
| Repeat 2 | none | 0 | 0 | Low |
| Repeat 3 | none | 0.15 | 155 | Low |

On main, two first visits of the same scene gave 1.10 and 1.16 s. Each first visit held Low, and no frame built ahead stalled. The changes after `179595eca` did not run on this phone: the hold of the builds ahead after a stall, WebGL2's probe, the fades at a calibration's switch, and the rule that measures a round again when a build shared it.
