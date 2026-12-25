Plans: calibration-visits 2026-12-24, at `85eaa24de` and at `9b01c0f28` of the branch that makes the calibration the default on the web. The later head drew one hidden frame of the built content while the first frame waited, so that the GPU's first use of that content would overlap the downloads and compiles. Four TestMu sessions, each a cold first visit of Creek, alternating the heads: runs 20261224-235532 and 20261224-235952 at `85eaa24de`, runs 20261224-235745 and 20261225-000202 at `9b01c0f28`.

Result: all four loads passed, in Safari on WebGPU. Creek, at a target of 30 fps.

The table gives times from the start of the load, from a log that the page wrote of every frame's time. Quiet from is the end of the last frame over 100 ms before the visit's end.

| Visit | First frame (s) | Quiet from (s) | Longest frame after the first (ms) | Frames over 100 ms (s) | Preset |
| --- | --- | --- | --- | --- | --- |
| `85eaa24de` cold 1 | 35.9 | 39.1 | 783 | 0.89 | Medium |
| `85eaa24de` cold 2 | 35.4 | 38.5 | 727 | 0.73 | Medium |
| `9b01c0f28` cold 1 | 37.1 | 40.2 | 657 | 0.77 | Low |
| `9b01c0f28` cold 2 | 36.3 | 39.5 | 823 | 0.94 | Low |

The hidden frame gained nothing: with it, the first frame and the quiet time both came about 1 s later, and the longest frame was mixed. The branch dropped it. Both visits with the hidden frame ended at Low, after a second round of Medium measured 26 to 34 ms of GPU time against a budget of 33 ms. Both visits without it ran out of time after one round of Medium and stayed there. Medium sits at the edge of the target on this phone.

Every visit of this set was slower to its first frame than the set before, about 36 s on both heads. Another builder's session may have shared the cloud's tunnel at the start of the set.
