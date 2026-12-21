# OnePlus Nord CE 3 (CPH2569) in the null3D app

- Device: OnePlus Nord CE 3 (CPH2569)
- OS: Android 14
- Browser: null3D app after 0.3.3
- GPU: Adreno (TM) 642L; WebGPU adapter: qualcomm adreno-6xx
- GPU paths: WebGPU
- Where: TestMu AI
- Memory: 8 or 12 GB

## Known issues

The build of ce6b5ce05 (light2.apk, SHA-256 b045359e9f91...) drew its first picture after 4,116 ms and the picture passed the limits for a phone with no reference, in one start. Creek at Low held 768 x 432 for 145 seconds in one start, with a picture GPU time of 1,334 ms (1,288 to 1,374 ms in 4 readings). The owner ruled that Creek need not run on phones with an Adreno 610, 619 or 642L, and the app shows a too-weak text there ([Phones that are too weak for a game](../../native-port.md#phones-that-are-too-weak-for-a-game)).
