# Oppo A96 (CPH2333) in the null3D app

- Device: Oppo A96 (CPH2333)
- OS: Android 11
- Browser: null3D app after 0.3.3
- GPU: Adreno (TM) 610; WebGPU adapter: qualcomm adreno-6xx
- GPU paths: WebGPU
- Where: TestMu AI
- Memory: 8 GB

## Known issues

The build of ce6b5ce05 (light2.apk, SHA-256 b045359e9f91...) drew its first picture after 8,757 ms and the picture passed the limits for a phone with no reference, in one start. Creek at Low held 320 x 180 for 167 seconds and lost the GPU at 384 x 216 six times in 340 seconds. The owner ruled that Creek need not run on phones with an Adreno 610, 619 or 642L, and the app shows a too-weak text there ([Phones that are too weak for a game](../../native-port.md#phones-that-are-too-weak-for-a-game)).
