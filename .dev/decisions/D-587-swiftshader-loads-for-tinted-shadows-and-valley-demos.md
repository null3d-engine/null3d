# D-587: Lighter SwiftShader loads for the tinted shadow scenes and the valley demos

Status: decided and built.

Summary: On SwiftShader alone, `colored-shadows-soft` and `colored-shadows-lamps` draw at Medium without MSAA and with only the standard panes and their instances, the `water` and `terrain` demos draw at Low, and `demo-sky` opens the water demo at Low on the software GPU. At High with MSAA, CI's software GPU lost its WebGL2 context on those scenes in run 53030001239 (E1302); at Medium without MSAA it still lost its context on the two tinted shadow scenes in run 53062631453. The real GPU's references keep the full look, and the SwiftShader references show the lighter look.

## Question

CI run 53030001239 failed five picture tests with E1302, "the render worker lost its GPU: the WebGL2 context was lost", and the `demo-sky` check on the water demo's WebGL2 sky failed with E1302 after one frame took 26,659 ms. Were these faults of the engine, or loads that the software GPU cannot draw in time? If they are loads, what is the lightest scene that still catches each test's fault? Run 53062631453 then showed the two tinted shadow scenes still losing the context at Medium without MSAA, so what kills it there?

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

### The second CI run: the tinted shadows still lose the context

Run 53062631453 on commit 2c262cc2a5 drew the two tinted shadow scenes at Medium without MSAA, with the cloud layer flat and 512-texel tiles, on all three SwiftShader tiers. WebGPU and compatibility mode passed. WebGL2 lost the context again, at nearly the same test times as at High with MSAA:

| Test on webgl2, run 53062631453 | Time | Result |
| --- | --- | --- |
| `colored-shadows-soft`, High with MSAA (run 53030001239) | 12.2 s | E1302; blank candidate |
| `colored-shadows-soft`, Medium without MSAA | 12.0 s | E1302; blank candidate, 93.990% of pixels differ from the webgpu reference |
| `colored-shadows-lamps`, High with MSAA (run 53030001239) | 11.0 s | E1302 |
| `colored-shadows-lamps`, Medium without MSAA | 11.3 s | E1302; blank candidate, 94.407% of pixels differ, red 160.50 levels |

Removing four times the fragment samples and a third of the soft taps did not move the time the context died, so the load that kills it does not follow the fragment work. The page result held the frame's digests and a blank readback: frame 1's commands were handed to the GPU, and the context was gone before the readback returned pixels. Every other test of the same shards passed.

What separates these two scenes from the WebGL2 tests that pass is tinted shadows joined to the soft shadow edges' code in one WebGL2 program:

| Scene on CI's Linux SwiftShader, webgl2 | Tint joined | Soft code joined | Result |
| --- | --- | --- | --- |
| `colored-shadows` (hard sun, no soft edges) | Yes | No | Passed in 3.6 s |
| `soft-shadow-materials` (soft sun, no tint) | No | Yes | Passed in 11.2 s |
| `lamp-soft-spot` and the other soft lamp tests | No | Yes | Passed |
| `colored-shadows-soft` (soft sun) | Yes | Yes | E1302 at 12.0 s |
| `colored-shadows-lamps` (soft spot) | Yes | Yes | E1302 at 11.3 s |

The scenes also draw more distinct material templates than the passing scenes: beside the standard panes and their instances they draw a masked pane, a cloth pane, a custom shader pane, a displaced pane and a skinned pane, each with the joined shader's build. A standard lit WebGL2 program joined with both is 215,326 bytes of GLSL, against 205,276 with the soft code alone and 158,041 with the tint alone, measured by joining a built standard-material program with the engine's joiners; the largest joined WGSL build measured 176,790 bytes. A Mac's arm64 SwiftShader (LLVM) compiles the joined GLSL and passes (lines below); CI's x86-64 SwiftShader (Subzero) loses its context. So the trigger is the tinted, soft WebGL2 program's build on Linux SwiftShader, not a fault in what the picture should show.

### A Mac's SwiftShader, before the switches

| Test, project `chromium-swiftshader` with `CI=1` | Result |
| --- | --- |
| `colored-shadows`, webgl2, full High with MSAA | Passed in 34.8 s |
| `colored-shadows-lamps`, webgl2, full High with MSAA | No result at 60 s; "building pipelines for 59248 ms, first frame not drawn" |
| `colored-shadows-soft`, webgl2, full High with MSAA | No result at 60 s; "presented 1, drawn 1, GPU done none" |
| `colored-shadows-lamps`, webgl2, Medium without MSAA | No result at 60 s with a cold shader cache; passed in 1.9 m with a 300 s wait and a warm cache |
| `demo-water`, webgl2, full High with MSAA | Passed in 2.8 m |
| `demo-terrain`, webgl2, full High with MSAA | No result at 180 s; "presented 61, GPU done none" |

A Mac's arm64 SwiftShader compiles WebGL2's large GLSL builds with LLVM, which takes about a minute for the soft sun and tint build, and then draws the frame. CI's x86-64 SwiftShader compiles with Subzero and loses its context instead; the two machines differ in that build, not in the scene's result.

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

- `colored-shadows-soft` and `colored-shadows-lamps` take `swiftShaderSwitches: ['preset=medium', 'antialias=preset', 'sketch:casters=plain']`. Medium keeps the 16 taps of each soft edge, the point light's six tiles with the spot light's one inside the atlas's eight, the tint map, the clouds and the physical sky. Without MSAA the four samples of each pixel go, and the scene draws FXAA as the presets below Ultra do (D-556); the shadow tiles fall from 1024 to 512 texels. The plain caster set drops the masked pane, the cloth pane, the custom shader pane, the displaced pane and the skinned pane, and keeps the red glass, the attenuation pane, the opaque pane, the instances and the black pane: tinted shadows from standard panes and instances, the soft edges of their shadows and the soft lamps stay, and five large shader builds go.
- The harness now takes a SwiftShader switch that begins `sketch:`, which sets a parameter of the sketch's own address on SwiftShader alone, as `sketch:casters=plain`. `runIn` applies it beside the page's switches, and a unit test holds its path.
- The demos `water` and `terrain` take `swiftShaderSwitches: ['preset=low']`, as the `ocean` demo already does. Low draws the analytic sky, two shadow cascades and FXAA, and keeps the water, the terrain materials, the shore and the sun's shadows. The image page adds `cloudSteps=0` to both, so they already drew the flat cloud layer before this change.
- `demo-sky.spec.ts` opens the water demo at Low on the software GPU, as it already opened the terrain demo there. The check reads the sky's top band; at Low the analytic sky still reads well above its floor, and the physical sky's first-frame work still runs on the real GPU and on WebGPU and WebGL2 at Medium elsewhere.
- The plain caster load is not yet confirmed by a CI run. Until one shows that the WebGL2 tinted shadow scenes draw and pass, this record claims only the measurements above: the lighter casters cut the build, and the join of tint and soft edges in a WebGL2 program is the trigger the measurements identify.
- The SwiftShader references of the four picture tests are owed to CI's own drawing, since a software-GPU reference comes from CI's Linux SwiftShader alone. The references stay as CI last drew them until a run started with `-f drawn-images=true` draws the lighter scenes. The plain casters move the two tinted shadow pictures beyond the old references' tolerance, as Low moves the two valley demos, so that run fails those four to save their drawings. Accept them with `bun run images:review --ci <run> --accept demo-water,demo-terrain,colored-shadows-soft,colored-shadows-lamps`. The real GPU's references did not change.

## Consequences

- CI's software GPU draws the two tinted shadow scenes at Medium without MSAA with the plain casters, and the two valley demos at Low. Their soft edges, tinted lamps and tinted shadows still draw in those runs; the five dropped casters, the four-times MSAA edges and the physical sky of the demos draw on the real GPU, in other browsers and on the devices.
- A run started with `-f drawn-images=true` draws these SwiftShader references; its drawings replace the old references through `bun run images:review --ci <run> --accept`. Until then all four tests fail against the old references on SwiftShader, and the two tinted shadow scenes also fail on WebGL2 for the context loss.
- `bun run images:review` treats the tests as lighter on SwiftShader, as `swiftShaderSwitches` beyond the shared switches makes it, so the album's other tiers are not compared with the real GPU's pictures for these tests.
