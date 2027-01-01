# D-587: Lighter SwiftShader loads for the tinted shadow scenes and the valley demos

Status: decided and built.

Summary: On SwiftShader alone, `colored-shadows-soft` and `colored-shadows-lamps` draw at Medium without MSAA, the `water` and `terrain` demos draw at Low, and `demo-sky` opens the water demo at Low on the software GPU. At High with MSAA, CI's software GPU lost its WebGL2 context on those scenes in run 53030001239 (E1302). The real GPU's references keep the full look, and the SwiftShader references show the lighter look.

## Question

CI run 53030001239 failed five picture tests with E1302, "the render worker lost its GPU: the WebGL2 context was lost", and the `demo-sky` check on the water demo's WebGL2 sky failed with E1302 after one frame took 26,659 ms. Were these faults of the engine, or loads that the software GPU cannot draw in time? If they are loads, what is the lightest scene that still catches each test's fault?

## Rule

Each test must pass on CI's slowest machines with a clear margin, at least twice its measured time, and must still catch the fault that it is for (D-88). The full look must stay the picture that the real GPU, Safari and the devices draw.

## Data

### CI and main

| Run and test | Time | Result |
| --- | --- | --- |
| Run 52997334081 on main (f17592adbd), `demo-water` on webgl2 | 20.6 s | Pass |
| The same, `demo-terrain` on webgl2 | 26.9 s | Pass |
| The same, the `demo-sky` water check on webgl2 | 15.7 s | Pass |
| Run 53030001239 on the branch (743e9eb434), `colored-shadows` on webgl2 | 3.6 s | Drew its frame; no SwiftShader reference yet |
| The same, `colored-shadows-soft` on webgl2 | 12.2 s | E1302; blank candidate, with no SwiftShader reference yet: it differs from the run's webgpu drawing in 93.990% of pixels, and from the real-GPU reference in 93.981% |
| The same, `colored-shadows-lamps` on webgl2 | 11.0 s | E1302 |
| The same, `demo-water` on webgl2 | 28.5 s | E1302; blank candidate, 95.175% of pixels differ |
| The same, `demo-terrain` on webgl2 | 40.5 s | E1302; blank candidate, 97.995% of pixels differ |
| The same, the `demo-sky` water check on webgl2 | 1.2 m | E1302 after two losses; one frame took 26,659 ms |

The same run drew `colored-shadows-soft`, `colored-shadows-lamps`, `demo-water` and `demo-terrain` on SwiftShader's WebGPU and compatibility tiers, and `demo-sky`'s water check at Medium on WebGPU in 58.4 s. Main's demos passed, so the extra load is the branch's look: main has no tinted shadows or soft lamps, and the branch's water and terrain demos draw its added look, so the scenes now go past Chrome's GPU time limit on CI's software GPU.

### A Mac's SwiftShader, before the switches

| Test, project `chromium-swiftshader` with `CI=1` | Result |
| --- | --- |
| `colored-shadows`, webgl2, full High with MSAA | Passed in 34.8 s |
| `colored-shadows-lamps`, webgl2, full High with MSAA | No result at 60 s; "building pipelines for 59248 ms, first frame not drawn" |
| `colored-shadows-soft`, webgl2, full High with MSAA | No result at 60 s; "presented 1, drawn 1, GPU done none" |
| `colored-shadows-lamps`, webgl2, Medium without MSAA | No result at 60 s with a cold shader cache; passed in 1.9 m with a 300 s wait and a warm cache |
| `demo-water`, webgl2, full High with MSAA | Passed in 2.8 m |
| `demo-terrain`, webgl2, full High with MSAA | No result at 180 s; "presented 61, GPU done none" |

A Mac's arm64 SwiftShader compiles WebGL2's large GLSL builds with LLVM, which takes about a minute for the soft sun and tint build. CI's x86-64 SwiftShader compiles with Subzero, so its pages reach the frame sooner and hang in the draw until Chrome loses the context. Both show the same excess load.

### A Mac's SwiftShader, with the switches

| Test | Switches | Result |
| --- | --- | --- |
| `colored-shadows-soft`, webgpu, compat, webgl2 | `preset=medium`, `antialias=preset` | Passed on all three tiers: 43.3 s, 44.5 s, and 1.0 to 1.1 m on webgl2 (a Mac's LLVM shader build takes most of that). The picture differs from the High reference in 0.017% of its pixels, mean 0.30 of 1 level, on webgpu and compat; webgl2 passed within the tolerance |
| `colored-shadows-lamps`, webgpu, compat, webgl2 | `preset=medium`, `antialias=preset` | Passed on all three tiers: 50.0 s, 47.6 s, 1.0 m. The picture differs from the High reference in 0.008% of pixels, mean 0.69 of 3 levels, on webgpu and compat; webgl2 0.012%, mean 1.29 |
| `demo-water`, webgpu, compat, webgl2 | `preset=low` | Drew on all three tiers in 38.9 s, 37.7 s and 32.7 s, against 2.8 m on webgl2 at High. The new drawing differs from the old High reference in 1.069% of pixels on webgl2, and passed the 1% Mac-against-CI limit on webgpu and compat |
| `demo-terrain`, webgpu, compat, webgl2 | `preset=low` | Drew on all three tiers in 49.6 s, 48.7 s and 52.4 s, against no result at 180 s on webgl2 at High. The new drawing differs from the old High reference in 2.087%, 1.877% and 1.974% of pixels (blue 4.58, 4.14 and 4.42 levels) |
| `demo-sky` water check, webgl2 and webgpu | preset Low on the software GPU | Passed in 32.8 s and 40.1 s; the top band read 78.4, 128.9, 162.0 with 0% black on webgl2, and 78.3, 128.9, 162.0 on webgpu, over the least of 50 |

How the data was produced: the CI figures come from the logs and picture artifacts of runs 52997334081 and 53030001239. The figures from a Mac with an Apple GPU come from `CI=1 NULL3D_PORT=7393 NULL3D_PRODUCTION_PAGES=skip bunx playwright test image/images.spec.ts` and `image/demo-sky.spec.ts` with `--project=chromium-swiftshader --workers=1`, on an M3 Max. The drawn pictures' shares come from the facts that `NULL3D_TAKE_IMAGES=1` wrote beside them.

## Decision

- `colored-shadows-soft` and `colored-shadows-lamps` take `swiftShaderSwitches: ['preset=medium', 'antialias=preset']`. Medium keeps the 16 taps of each soft edge, the point light's six tiles with the spot light's one inside the atlas's eight, the tint map, the clouds and the physical sky. Without MSAA the four samples of each pixel go, and the scene draws FXAA as the presets below Ultra do (D-556); the shadow tiles fall from 1024 to 512 texels. At High with MSAA the software GPU had about six times the fragment work and lost its WebGL2 context.
- The demos `water` and `terrain` take `swiftShaderSwitches: ['preset=low']`, as the `ocean` demo already does. Low draws the analytic sky, two shadow cascades and FXAA, and keeps the water, the terrain materials, the shore and the sun's shadows. The image page adds `cloudSteps=0` to both, so they already drew the flat cloud layer before this change.
- `demo-sky.spec.ts` opens the water demo at Low on the software GPU, as it already opened the terrain demo there. The check reads the sky's top band; at Low the analytic sky still reads well above its floor, and the physical sky's first-frame work still runs on the real GPU and on WebGPU and WebGL2 at Medium elsewhere.
- The SwiftShader references of the four picture tests are owed to CI's own drawing, since a software-GPU reference comes from CI's Linux SwiftShader alone. The references stay as CI last drew them until a run started with `-f drawn-images=true` draws the lighter scenes. The readings from a Mac with an Apple GPU used the widened local software tolerance; on CI's Linux SwiftShader the tests' own limits apply (0.5% of pixels, 1 level mean). At those limits `colored-shadows-soft` (0.017% of pixels, mean 0.30) and `colored-shadows-lamps` (0.008%, mean 0.69) pass on WebGPU and compatibility mode. `colored-shadows-lamps` on WebGL2 measured 0.012% of pixels and mean 1.29 levels, over the 1-level limit, and `colored-shadows-soft`'s WebGL2 mean was not stated, so either may also fail that run. The two valley demos differ beyond the tolerance at Low on every tier. The first CI run after this change therefore fails whichever of these drawings do not pass, and accepts the run's drawings with `bun run images:review --ci <run> --accept demo-water,demo-terrain`, with `colored-shadows-lamps` or `colored-shadows-soft,colored-shadows-lamps` beside them when those fail. The real GPU's references did not change.

## Consequences

- CI's software GPU draws the two tinted shadow scenes at Medium without MSAA and the two valley demos at Low. Their soft edges, tinted lamps and tinted shadows still draw in those runs; the four-times MSAA edges and the physical sky of the demos draw on the real GPU, in other browsers and on the devices.
- A run started with `-f drawn-images=true` draws these SwiftShader references; its drawings replace the old High references through `bun run images:review --ci <run> --accept`. Until then `demo-water` and `demo-terrain` fail against the old references on every SwiftShader tier, and `colored-shadows-lamps` on WebGL2 may fail too (its Mac reading was mean 1.29 levels against the 1-level limit); `colored-shadows-soft` on WebGL2 was not measured.
- `bun run images:review` treats the tests as lighter on SwiftShader, as `swiftShaderSwitches` beyond the shared switches makes it, so the album's other tiers are not compared with the real GPU's pictures for these tests.
