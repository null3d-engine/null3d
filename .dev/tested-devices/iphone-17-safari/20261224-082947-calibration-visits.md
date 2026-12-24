Plans: calibration-visits 2026-12-24, at `0191fcfe8` of the branch that makes the calibration the default on the web. TestMu sessions in runs 20261224-082947 and 20261224-083203, each a first visit and its repeat. A third session, run 20261224-082553, failed in the cloud before its page started.

Result: every load that started passed, in Safari on WebGPU. Creek.

The table gives the time in frames longer than 100 ms, from the first frame to the calibration's end, from a log that the page wrote of every frame's time.

| Visit | Frames over 100 ms (s) | Longest frame (ms) | Frames built ahead | Preset |
| --- | --- | --- | --- | --- |
| First 1 | 17.13 | 6242 | 2 | Medium |
| First 2 | 12.11 | 6101 | 2 | Low |
| Repeat 1 | 2.29 | 1077 | 4 | Medium |
| Repeat 2 | 0 | 0 | 0 | Low |

The longest frame of each first visit, about 6 s, is a freeze that main has too: the running preset's 25 pipelines build before its first frames show. The builds ahead stopped after one stall, and no frame that built ahead waited for its pipelines. The first repeat visit went on from its unfinished calibration at Medium. The runner loaded each repeat visit from another address than its first visit. So the repeat visit found none of the notes that the first one stored under the page's address, such as the stalls of the builds ahead. A player's return at the same address finds them.
