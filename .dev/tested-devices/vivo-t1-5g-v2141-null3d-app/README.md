# Vivo T1 5G (V2141) in the null3D app

- Device: Vivo T1 5G (V2141)
- OS: Android 12
- Browser: null3D app after 0.3.3
- GPU: Adreno (TM) 619; WebGPU adapter: qualcomm adreno-6xx
- GPU paths: WebGPU
- Where: TestMu AI
- Memory: 4, 6 or 8 GB

## Known issues

The build of ce6b5ce05 (light2.apk, SHA-256 b045359e9f91...) drew its first picture after 6,651 ms and the picture passed the limits for a phone with no reference, in one start. Creek had no whole run; at Low it lost the GPU at 528 x 297 twice in 144 seconds and at 595 x 335 eight times in 334 seconds, in one start each. The owner ruled that Creek need not run on phones with an Adreno 610, 619 or 642L, and the app shows a too-weak text there ([Phones that are too weak for a game](../../native-port.md#phones-that-are-too-weak-for-a-game)).
