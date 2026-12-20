# iPhone 15 in Safari

- Device: iPhone 15 (BrowserStack's device list), 393 x 852 at 3x, 4 cores
- OS: iOS 26 (BrowserStack's device list)
- Browser: Safari 26.6.1
- GPU: Apple GPU; WebGPU adapter: apple
- GPU paths: WebGPU, compatibility mode, WebGL2
- Where: BrowserStack Automate
- Memory: 6 GB

## Known issues

On WebGPU and in compatibility mode, edges and fine patterns differ from the reference, so 14 image tests fail ([run](20261220-081928-smoke.md)).
The engine smooths edges with FXAA on this phone, because Safari keeps multisampled targets in memory ([D-450](../../decisions/D-450-mobile-fxaa-without-transient-attachments.md)), and the reference pictures use MSAA.
On the KTX2 page, FXAA applied to the reference accounts for nearly the whole difference. The other pages need a reference drawn with FXAA before their result can be judged.

Safari refuses the engine's shared memory of 1,024 MiB (E1109) on `frame-destroyed-restarts-pipelined`, as on the other cloud iPhones ([Device sessions](../../devices.md)).
