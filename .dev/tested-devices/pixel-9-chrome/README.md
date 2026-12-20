# Pixel 9 in Chrome

- Device: Pixel 9, 412 x 924 at 2.625x, 8 cores
- OS: Android 17
- Browser: Chrome 152.0.7977.54
- GPU: Mali-G715; WebGPU adapter: arm valhall
- GPU paths: WebGPU, compatibility mode, WebGL2
- Where: BrowserStack Automate
- Memory: 12 GB

## Known issues

On WebGPU at High, the clouds of the sky background have hard edges, as on the Pixel 7 ([run](20261220-085007-smoke.md)).
The cause is not known yet. The same page passes in compatibility mode.

The phone grows hot in long benchmark runs.
In the S1 background runs, runs 2 to 5 drew 33 to 42 fps ([run](20261004-earlier-runs.md)).
They took 14.1 to 17.4 ms of GPU time on every page.
The GPU timer's pass times overlap on this GPU, so only the whole frame's GPU time is reliable.
