# Galaxy Tab A9+ (SM-X216B) in the null3D app

- Device: Galaxy Tab A9+ (SM-X216B)
- OS: Android 14
- Browser: null3D app after 0.3.3
- GPU: Adreno (TM) 619; WebGPU adapter: qualcomm adreno-6xx
- GPU paths: WebGPU
- Where: BrowserStack App Automate
- Memory: 4 or 8 GB

## Known issues

The build of ce6b5ce05 (light2.apk, SHA-256 b045359e9f91...) drew its first picture after 8,691 ms and the picture passed the limits for a phone with no reference, in one start. Creek at Low held 420 x 635, the phone's upright screen, for 420 seconds in one start, and lost the GPU at 744 x 1123 in 180 seconds. The owner ruled that Creek need not run on phones with an Adreno 610, 619 or 642L, and the app shows a too-weak text there ([Phones that are too weak for a game](../../native-port.md#phones-that-are-too-weak-for-a-game)).
