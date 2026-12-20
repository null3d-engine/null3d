# Galaxy S25 (SM-S931B) in Edge

- Device: Galaxy S25 (SM-S931B), 360 x 780 at 3x, 8 cores
- OS: Android 15
- Browser: Edge 145.0.3800.99
- GPU: Adreno (TM) 830; WebGPU adapter: qualcomm adreno-8xx
- GPU paths: WebGPU, compatibility mode, WebGL2
- Where: BrowserStack Automate
- Memory: 12 GB

## Known issues

Edge ignores the session's certificate capability, so the runner clicks the warning page's link ([#297](https://github.com/null3d-engine/null3d/pull/297)).
Under BrowserStack Automate, the browser can give the runner page no animation frames, and the session cannot bring the tab to the front ([run](20261013-072446-smoke.md)).
Test this browser in BrowserStack Live, where a person holds the device, or run it again for a new session.
