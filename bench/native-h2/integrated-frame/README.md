# Integrated frame spike

One loop runs the engine's real scene update, its real draw-list replay, the packed bridge and a
real Dawn submit, in that order, on the iOS simulator. The measurement and the remaining gap are in
[`../notes/h2-integrated-frame.md`](../notes/h2-integrated-frame.md).

## Layout

- `src/harness.ts`: the loop, the setup and prime phases, the per-frame timing and the result.
- `src/device.ts`: the bridge device. It packs each GPU call with `replay/src/binding-v2.ts`,
  derives the handle list from tagged GPU objects, and crosses to the host.
- `src/native.ts`: the host functions and the clock.
- `native/H2IntegratedHost.mm`: Dawn setup, the JavaScriptCore callbacks and the result file.
- `native/AppDelegate.mm`, `native/main.mm`: the app shell.
- `scripts/build.sh`: the bundle, the real WGSL and the app.
- `scripts/run-simulator.sh`: install, run and check on the simulator.

The decoder and the handle table are the earlier spike's, compiled from `../dawn-spike/src/`. The
decoder gained the live-feed methods in `H2PackedDecoder.h` and `.mm`. The scene harness exports its
runner factory from `../scene/src/harness.ts`.

## Build and run

```sh
bash scripts/build.sh
bash scripts/run-simulator.sh
```

The bundle is `integrated-frame.js` and is ignored by git. The result and log are written to the
app's Documents folder and copied into `build/evidence/`.

Override the simulator with `H2_SIM_DEVICE` or `H2_SIM_UDID`. The build reuses the pinned Dawn cache
at `~/Library/Caches/h2-dawn/`.
