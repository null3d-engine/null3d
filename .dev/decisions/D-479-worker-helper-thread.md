# D-479: Keep the helper thread for the web build's workers

Status: decided for A1. Built: the native host's helper-thread worker, the test-only inline mode and
the live load probe. Pending: a phone run of the load frame test. The helper thread remains the
default, and the inline switch stays off unless a test sets it.

Summary: On the host-GPU emulator, inline Creek loading had 102 frame stalls of at least 50 ms
against 40 with the helper thread, and took 60.4 s to settle against 44.2 s. The longest single
callback interval was 1.79 s inline against 3.31 s helper, but both were dominated by the emulator's
draw-list replay CPU time. Keep the helper thread for the web build's workers.

## Question

How should the native host run the web build's worker work, such as the glTF worker that loads
Creek's garden and plants: on a helper thread or inline on the sketch thread?

## Rule

Keep the helper thread as the default. An inline fallback is acceptable only if it does not add
stalls and does not lengthen Creek's load, under the same emulator conditions. The decision uses
both the callback interval probe and the engine's own frame measure during the load, because the
host-GPU emulator's draw-list replay takes much of each slow frame. The load's figures are in the
[Creek note](../../bench/native-h2/notes/h2-creek-frame.md).

## Data

| Measure | Helper thread (default) | Inline fallback | Device and method |
| --- | ---: | ---: | --- |
| Longest frame callback interval | 3313.916 ms at 12,267 ms | 1788.947 ms at 31,814 ms | 960 x 540, density 160, Low, single build |
| Mean / p50 / p95 / p99 callback interval | 297.023 / 16.636 / 1397.928 / 2707.619 ms | 251.649 / 13.051 / 1026.710 / 1415.965 ms | Same probe |
| Stalls >= 50 / 100 / 250 ms | 40 / 39 / 35 | 102 / 100 / 94 | Same probe |
| Frames in load and load duration | 145 frames, 44.170 s | 236 frames, 60.411 s | Same probe |
| First frame | 5726.594 ms | 5570.513 ms | Same probe |
| Engine slow frames in load (> 50 ms) | 20 | 55 | `engine.measure(100, { slowMs: 50 })` |
| Longest engine presented frame interval in load | 4033.525 ms | 2717.986 ms | Same measure |
| Longest main-thread CPU busy frame in load | 2039.108 ms | 1287.473 ms | Same measure |
| Main-thread CPU busy time median / p95 / max over 100 s | 1057.200 / 1392.853 / 2039.108 ms | 545.713 / 1044.169 / 1287.473 ms | Same measure |
| GPU time median / max over 100 s | 14.287 / 17.629 ms | 13.500 / 18.678 ms | Same measure |

The emulator's draw-list replay took almost all of each slow frame's main-thread busy time in both
modes: the highest busy frame was 2038 ms of replay in helper and 1286 ms of replay in inline.
That emulator cost, not the worker mode, set the longest callback intervals. Inline added 62 stalls
at or above 50 ms and 16.2 s to the load.

How the data was produced: the arm64 live app at source commit
`4feb3ad8e54684b4e9573c40682467ad2a39ebe0` (APK SHA-256
`850c318009380255eb90de6ca25a4d880762ed1c90a8737718ac3872e0ee7e26`) ran on the `h2-jsc-16k`
16 KiB Android 16 emulator with `-gpu host -memory 6144 -no-window -no-audio -no-boot-anim
-no-snapshot -read-only -port 5582`, `wm size 960x540` and `wm density 160`. The helper run used
`adb -s emulator-5582 shell am start -W -n dev.null3d.nativehost.live/.CreekActivity --ez load_probe
true`; the inline run added `--ez inline_workers true`. The probe measured animation frame callback
intervals from before `createEngine` until `engine.settled` and the 500 ms settle wait. The engine
measure started after `createEngine` resolved and ran for 100 s with `slowMs: 50`; the load slow
frames are those that ended before the settle time. The logs and parsed figures are
`live-load-helper-log.txt`, `live-load-inline-log.txt` and `live-load-frames.json` in
`bench/native-h2/creek-frame/results/`. No phone has run this test.

## Look

Both modes draw the same Creek scene with the same picture. There is no look difference.

## Decision

Keep the helper thread as the way the native host runs the web build's workers. Inline fallback is
rejected because it does not meet the rule: it tripled the stall count at 50 ms and added 16.2 s to
the load. The longest callback interval alone was lower inline, but the emulator replay cost
dominated both runs, and the stall count and load time show that inline serializes worker work into
the sketch thread. The inline mode stays test-only, behind a native global and the live app's
`inline_workers` extra.

## Consequences

The native host keeps its helper-thread worker and default behavior. `native/host/worker.cpp` and
`native/host/event_loop.cpp` hold the test-only inline path, and the live app keeps the `load_probe`
and `inline_workers` extras for the measurement. The Creek note records the test statement, result
and evidence. Shipped defaults, the web build and its sizes do not change. A phone run of the same
test remains open.
