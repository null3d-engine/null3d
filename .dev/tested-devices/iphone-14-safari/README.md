# iPhone 14 in Safari

- Device: iPhone 14 (BrowserStack's device list), 390 x 844 at 3x
- OS: iOS 18.0
- Browser: Safari 18.0
- GPU: Apple GPU
- GPU paths: WebGL2
- Where: BrowserStack Automate
- Memory: 6 GB

## Known issues

On BrowserStack Automate, Safari refuses the engine's shared memory of 1,024 MiB (E1109) on `frame-destroyed-restarts-pipelined`, which starts and stops engines in frames that it removes.
The iPhone 16 and the iPhone 18 Pro there fail the same page, and the owner's iPad passes it outside the cloud ([Device sessions](../../devices.md)).
