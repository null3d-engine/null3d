# Integrated frame spike

One loop runs the engine's real scene update, its real draw-list replay, the packed bridge and a
real Dawn submit, in that order, on the iOS simulator and on a device. The measurement, the iPad
sessions and the remaining gap are in
[`../notes/h2-integrated-frame.md`](../notes/h2-integrated-frame.md).

## Layout

- `src/harness.ts`: the loop, the setup and prime phases, the decode-only pass, the per-frame timing
  and the result. The host advances it one frame at a time with `begin`, `chunk` and `finish`.
- `src/device.ts`: the bridge device. It packs each GPU call with `replay/src/binding-v2.ts`, derives
  the handle list from tagged GPU objects, and crosses to the host.
- `src/native.ts`: the host functions and the clock.
- `native/H2IntegratedHost.mm`: Dawn setup, the JavaScriptCore callbacks, the run-loop driver and the
  result file.
- `native/AppDelegate.mm`, `native/main.mm`: the app shell.
- `scripts/build.sh`: the bundle, the real WGSL and the simulator or device app.
- `scripts/run-simulator.sh`: install, run and check on the simulator.
- `scripts/run-device.sh`: install, run the device sessions and pool them.
- `scripts/merge-sessions.mjs`: pool the per-frame samples of several device sessions.

The decoder and the handle table are the earlier spike's, compiled from `../dawn-spike/src/`. The
decoder gained the live-feed and decode-only methods in `H2PackedDecoder.h` and `.mm`. The scene
harness exports its runner factory from `../scene/src/harness.ts`.

## Build and run

Simulator:

```sh
bash scripts/build.sh
bash scripts/run-simulator.sh
```

iPad, three 40-frame sessions pooled into 120 measured frames:

```sh
# The name "Apple Development: Ramesh Nair (MDCZ7ZF3V5)" matches two certificates.
H2_SIGN_IDENTITY=64DB2ECD9D73A0B16FE79336728A4F1DAE6C8FB5 \
  H2_FRAMES=40 H2_WARMUP=10 H2_DECODE_FRAMES=10 \
  bash scripts/build.sh --device
H2_FRAMES=40 H2_WARMUP=10 H2_DECODE_FRAMES=10 H2_DEVICE_SESSIONS=3 \
  bash scripts/run-device.sh
```

The device driver retains about 21 MB per submitted frame, so a single long run is killed by the
system. Each session starts a fresh app and device; the merge tool pools their steady-state frames.
The frame count, warm-up and decode frames come from the app's `Info.plist` (`H2Frames`,
`H2Warmup`, `H2DecodeFrames`, `H2DrainEvery`), which the device build sets.

The bundle is `integrated-frame.js` and is ignored by git. The result and log are written to the
app's Documents folder and copied into `build/evidence/` or `build/device-evidence/`.

Override the simulator with `H2_SIM_DEVICE` or `H2_SIM_UDID`, and the iPad with `H2_DEVICE`. The
build reuses the pinned Dawn cache at `~/Library/Caches/h2-dawn/`.
