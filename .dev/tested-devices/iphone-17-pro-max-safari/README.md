# iPhone 17 Pro Max in Safari

- Device: iPhone 17 Pro Max (BrowserStack's device list), 440 x 956 at 3x, 4 cores
- OS: iOS 26 (BrowserStack's device list)
- Browser: Safari 26.6
- GPU: Apple GPU; WebGPU adapter: apple
- GPU paths: WebGPU
- Where: BrowserStack Automate
- Memory: 12 GB

## Known issues

Safari compiles WebGPU pipelines one after another and draws nothing meanwhile, 0.35 to 0.55 s for each lit material ([D-500](../../decisions/D-500-first-visit-on-a-phone.md)).
