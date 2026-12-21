# Huawei Nova 11 SE (BON-AL00) in the null3D app

- Device: Huawei Nova 11 SE (BON-AL00)
- OS: Android 12
- Browser: null3D app after 0.3.3
- GPU: Adreno (TM) 610; WebGPU adapter: qualcomm adreno-6xx
- GPU paths: WebGPU
- Where: BrowserStack App Automate
- Memory: 8 GB

## Known issues

The start line fails on the build of ce6b5ce05 (light2.apk, SHA-256 b045359e9f91...): the first picture took 10,356 ms against the 10,000 ms limit, in one start. The picture line passes: 0.003% of pixels past the threshold, mean 0.288. Creek lost its GPU device three times in 90 seconds and then stopped; at a third of the picture size it kept the GPU in five starts. The owner ruled that Creek need not run on phones with an Adreno 610, 619 or 642L, and the app shows a too-weak text there ([Phones that are too weak for a game](../../native-port.md#phones-that-are-too-weak-for-a-game)).
