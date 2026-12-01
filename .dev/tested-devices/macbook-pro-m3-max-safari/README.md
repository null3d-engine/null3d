# MacBook Pro (M3 Max) in Safari

- Device: MacBook Pro (M3 Max), 14 cores, 36 GB
- OS: macOS 26.2
- Browser: Safari 26.2
- GPU: Apple GPU; WebGPU adapter: apple
- GPU paths: WebGPU, compatibility mode, WebGL2
- Where: a Mac, the server

## Known issues

The stats page reports 0 objects and 0 triangles on WebGPU while its scene draws, so `stats-webgpu`
fails ([run](20261201-182846-smoke.md)). The same failure appears on the cloud iPad Pro 13, and
Chrome and Firefox pass, so it is Safari's WebGPU stats path.

The warm-up page's first frame built 21 pipelines at the High preset, where the check expects 28 or
29 ([run](20261201-182846-smoke.md)). It reproduces with the page alone ([isolated
run](20261201-225814-smoke.md)), so it is not a pipeline-cache effect. Safari draws directly, on the
probe-faster path, with no transient attachments and fewer device features, and the check subtracts
only the culling pipeline for direct draws. The warm-up plays at High with no new pipelines, so this
is a check-expectation issue, not an engine fault.

Safari keeps the memory of stopped engines in removed frames, so `frame-destroyed-restarts-pipelined`
fails with E1109 after 37 starts and stops in frames, and fails again when the page re-runs
([run](20261201-182846-smoke.md), [rerun](20261201-190728-smoke.md)). This is the WebKit memory
retention recorded for Safari and iOS ([D-92](../../decisions/D-92-safari-removed-frames.md)).
