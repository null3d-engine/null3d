# MacBook Pro (M3 Max) in Firefox

- Device: MacBook Pro (M3 Max), 14 cores, 36 GB
- OS: macOS 26.2
- Browser: Firefox 160.0; earlier runs reported 158.0.1 and 158.0
- GPU: not recorded
- GPU paths: WebGPU, compatibility mode, WebGL2; the cluster cost run passes on all three
- Where: a Mac, the server
- Memory: 36 GB

## Known issues

The terrain add-on ran on core WebGPU, and the page cases recorded no adapter.

Firefox offers no `WEBGL_multi_draw`, so the WebGL2 path takes the engine's fallback wherever a feature has one.
