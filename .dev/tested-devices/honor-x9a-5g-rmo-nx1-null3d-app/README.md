# HONOR X9a 5G (RMO-NX1) in the null3D app

- Device: HONOR X9a 5G (RMO-NX1)
- OS: Android 13
- Browser: null3D app after 0.3.3
- GPU: Adreno (TM) 619; WebGPU adapter: qualcomm adreno-6xx
- GPU paths: WebGPU
- Where: TestMu AI
- Memory: 8 GB

## Known issues

The build of ce6b5ce05 (light2.apk, SHA-256 b045359e9f91...) drew its first picture after 7,185 ms and the picture passed the limits for a phone with no reference, in one start. Creek at Low lost the GPU at 528 x 297 five times in 333 seconds and at 595 x 335 eight times in 339 seconds, in one start each. The owner ruled that Creek need not run on phones with an Adreno 610, 619 or 642L, and the app shows a too-weak text there ([Phones that are too weak for a game](../../native-port.md#phones-that-are-too-weak-for-a-game)).
