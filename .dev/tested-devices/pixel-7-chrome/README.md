# Pixel 7 in Chrome

- Device: Pixel 7, 412 x 915 at 2.625x, 8 cores; it reports 8 GB of memory
- OS: Android 13
- Browser: Chrome 152.0.7977.54
- GPU: Mali-G710; WebGPU adapter: arm valhall
- GPU paths: WebGPU, compatibility mode, WebGL2
- Where: BrowserStack Automate
- Memory: 8 GB

## Known issues

On WebGPU at High, square blocks of see-through lines and sprites are missing from the picture, and the clouds of the sky background have hard edges ([run](20261220-075217-smoke.md)).
The three faults came back in a new session ([run](20261220-084600-smoke.md)). The cause is not known yet. The same pages pass on WebGL2.
