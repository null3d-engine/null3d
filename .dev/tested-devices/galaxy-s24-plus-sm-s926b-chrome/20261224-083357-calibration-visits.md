Plans: calibration-visits 2026-12-24, at `0191fcfe8` of the branch that makes the calibration the default on the web, against main at `e0743fa08`. TestMu sessions on WebGL2, as the phone's Chrome gives no WebGPU adapter: the branch in runs 20261224-083357, 20261224-083607 and 20261224-083804, and main in runs 20261224-085142 and 20261224-085342. Main's first session failed in the cloud before its page started. Each run is a first visit and its repeat.

Result: every load that started passed, in Chrome 149.0.7827.48 on Android 14. Creek.

The table gives the time in frames longer than 100 ms, from the first frame to the calibration's end, from a log that the page wrote of every frame's time. Low's cost is the larger of its GPU delay and its CPU work for each frame.

| Visit | Frames over 100 ms (s) | Longest frame (ms) | Low (fps) | Low's cost (ms) | Medium (fps) | Preset |
| --- | --- | --- | --- | --- | --- | --- |
| Branch 1 | 8.56 | 2786 | 30.0 | 48.2 | 10.7 | Low |
| Branch 2 | 8.03 | 2734 | 33.6 | 48.4 | 7.1 | Low |
| Branch 3 | 8.20 | 2838 | 32.6 | 47.5 | 6.1 | Low |
| Main 1 | 4.14 | 2685 | 31 | | | Low |
| Main 2 | 4.15 | 2668 | 31 | | | Low |

On the branch, Low held 30 to 33.6 fps against a target of 30, so the calibration tried Medium. The switch took about 2 s, Medium's 36 pipelines included, and its frames took 170 to 230 ms. Main measured Low twice against a target of 60, and stayed there. The longest frame, of about 2.7 s, came on both sides. No frame built ahead, as the phone's WebGL2 compiles no programs in the background. Repeat visits had no frame over 100 ms on either side. The runner loaded each repeat visit from another address than its first visit. So the repeat visit found none of the notes that the first one stored under the page's address, such as the stalls of the builds ahead. A player's return at the same address finds them.
