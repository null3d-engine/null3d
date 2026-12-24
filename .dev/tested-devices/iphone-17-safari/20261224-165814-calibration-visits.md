Plans: calibration-visits 2026-12-24, four cold first visits that alternate between main at `91b4d792f` and the branch that makes the calibration the default on the web at `87c1835ec`. Four TestMu sessions: main in runs 20261224-165814 and 20261224-170334, the branch in runs 20261224-170049 and 20261224-170609.

Result: all four loads passed, in Safari on WebGPU. Creek, at a target of 30 fps.

The table gives the time in frames longer than 100 ms, from the first frame to the calibration's end, from a log that the page wrote of every frame's time. The first frame and the last frame over 100 ms are times from the start of the load.

| Visit | Head | First frame (s) | Last frame over 100 ms ends (s) | Frames over 100 ms (s) | Longest frame (ms) |
| --- | --- | --- | --- | --- | --- |
| 1 | main | 23.5 | 52.2 | 10.15 | 8069 |
| 2 | branch | 28.5 | 74.1 | 14.51 | 8614 |
| 3 | main | 24.8 | 51.5 | 10.99 | 6519 |
| 4 | branch | 24.5 | 65.7 | 15.25 | 8940 |

Main and the branch both froze for 6.5 to 8.9 s after the first frame. In each freeze, the 12 pipelines of the plants' sway material built: five main-pass shader modules of about 115 KB of WGSL each and three shadow modules of 32 KB to 40 KB. All 12 ended in the same millisecond, when the freeze ended. The plants join after the first frame, so their builds land in play.

The plants' builds ended 24.6 s after the first frame on main, and 32.8 s and 37.3 s after it on the branch. On the branch, the calibration's rounds and the switch to High's 23 builds, which took 3.4 s to 3.5 s, ran in the same time.
