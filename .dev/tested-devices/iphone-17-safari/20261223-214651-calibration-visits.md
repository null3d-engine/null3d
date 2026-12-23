Plans: calibration-visits 2026-12-24, at `ceff47243` of the branch that makes the calibration the default on the web, after main's first-visit change merged into it. Three cloud sessions, runs 20261223-214651, 20261223-221306 and 20261223-221446, and from each the first visit and its repeat visit. The same plan ran on main at `bbc067294` with `presetCheck: 'first-run'`, which calibrates without building presets ahead, in runs 20261223-221916, 20261223-222119 and 20261223-222308.

Result: every load passed, in Safari 26.5 and 26.6. Creek on WebGPU. A cloud session gives one true first visit: Safari keeps its compiled shaders between loads, so the session's later cold loads drew their first frame at 2.3 s and are left out.

| Visit | First frame (s) | Scene built (s) | First frame to calibration start (s) | Calibration end (s) | Preset |
| --- | --- | --- | --- | --- | --- |
| Branch 1 | 17.0 | 36.7 | 20.3 | 22.7 | Low |
| Branch 2 | 15.9 | 35.1 | 19.7 | 22.1 | Low |
| Branch 3 | 16.4 | 37.2 | 21.4 | 23.8 | Low |
| Main 1 | 26.0 | 52.0 | 26.3 | 29.8 | Low |
| Main 2 | 18.6 | 38.2 | 20.2 | 23.8 | Low |
| Main 3 | 17.7 | 34.6 | 17.4 | 21.0 | Low |

The first frame and the scene built count from the page's start. The calibration's start and end count from the first frame. The presets built ahead added no time that these loads show: the median time from the first frame to the calibration's start was 20.3 s on the branch and 20.2 s on main, whose own loads spread from 17.4 to 26.3 s. That time is the scene's own load, the garden, its textures and its plants' materials, which both wait for.

Each calibration read Low at 43 to 51 frames a second against a target of 60, and ended at Low after two rounds, so no heavier preset ran. A repeat visit took the stored result and ran no calibration: the branch's first frames came at 9.8, 4.1 and 4.3 s, and main's at 4.1, 4.1 and 4.0 s. The 9.8 s load came straight after its first visit, in the same session.
