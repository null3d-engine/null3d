# iPhone 15 in Safari

- Device: iPhone 15 (BrowserStack's device list), 393 x 852 at 3x, 4 cores
- OS: iOS 26 (BrowserStack's device list)
- Browser: Safari 26.6.1
- GPU: Apple GPU; WebGPU adapter: apple
- GPU paths: WebGPU, compatibility mode, WebGL2
- Where: BrowserStack Automate
- Memory: 6 GB

## Known issues

On WebGPU and in compatibility mode, edges and fine patterns differ from the reference: along them, every second pixel is mixed with its neighbour ([run](20261220-081928-smoke.md)).
WebGL2 draws the same pages cleanly, and the cause is not known yet.

Safari refuses the engine's shared memory of 1,024 MiB (E1109) on `frame-destroyed-restarts-pipelined`, as on the other cloud iPhones ([Device sessions](../../devices.md)).
