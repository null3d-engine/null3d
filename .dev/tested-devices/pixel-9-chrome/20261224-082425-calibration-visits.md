Plans: calibration-visits 2026-12-24, at `0191fcfe8` of the branch that makes the calibration the default on the web, against main at `e0743fa08`. BrowserStack sessions: the branch in runs 20261224-082425, 20261224-082600 and 20261224-082745, and main in runs 20261224-084758 and 20261224-084936. Main's third session failed in the cloud before its page started. Each run is a first visit and its repeat.

Result: every load that started passed, in Chrome on WebGPU. Creek.

The table gives the time in frames longer than 100 ms, from the first frame to the calibration's end, from a log that the page wrote of every frame's time.

| Visit | Frames over 100 ms (s) | Longest frame (ms) | Frames built ahead | Preset |
| --- | --- | --- | --- | --- |
| Branch 1 | 1.40 | 432 | 3 | Low |
| Branch 2 | 1.73 | 432 | 8 | Low |
| Branch 3 | 1.35 | 411 | 3 | Low |
| Main 1 | 1.10 | 334 | 0 | Low |
| Main 2 | 1.16 | 351 | 0 | Low |

Each calibration read Low at 12.9 to 13 frames a second against 30 on the branch, and ended at Low after one round. Main measured Low twice at 12 to 13. So nothing that the branch built ahead was used, and the builds ahead gave gaps of up to 432 ms. No frame that built ahead waited for its pipelines. Repeat visits took the stored result: the branch had 0.17, 0.11 and 0 s of frames over 100 ms, and main 0 and 0 s. The runner loaded each repeat visit from another address than its first visit, so the repeat visit found none of the notes that the first one stored under the page's address, such as the stalls of the builds ahead. A player's return at the same address finds them.
