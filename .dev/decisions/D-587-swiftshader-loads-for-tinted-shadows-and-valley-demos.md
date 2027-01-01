# D-587: Lighter SwiftShader loads for the tinted shadow scenes and the valley demos

Status: decided and built.

Summary: On SwiftShader alone, `colored-shadows-soft` and `colored-shadows-lamps` draw at Medium without MSAA, at 240 x 135 pixels, with the lighting kinds that draw nothing there left out of their shaders; that leave-out stops the preset's contact shadows, which draw nothing here because the casters write no depth. The `water` and `terrain` demos draw at Low, and `demo-sky` opens the water demo at Low on the software GPU. CI's software GPU lost its WebGL2 context on the tinted shadow scenes in runs 53030001239, 53062631453 and 53079092639 (E1302), whatever their MSAA, soft tap count or caster count. The real GPU's references keep the full look, and the SwiftShader references show the lighter look. The smaller canvas awaits a CI run.

## Question

CI run 53030001239 failed five picture tests with E1302, "the render worker lost its GPU: the WebGL2 context was lost", and the `demo-sky` check on the water demo's WebGL2 sky failed with E1302 after one frame took 26,659 ms. Were these faults of the engine, or loads that the software GPU cannot draw in time? If they are loads, what is the lightest scene that still catches each test's fault? Runs 53062631453 and 53079092639 then showed that the two tinted shadow scenes still lost the context at Medium without MSAA and with fewer caster templates, so what kills it there?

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

### The second and third CI runs: the tinted shadows still lose the context

Run 53062631453 on commit 2c262cc2a5 drew the two tinted shadow scenes at Medium without MSAA, with the cloud layer flat and 512-texel tiles. WebGPU and compatibility mode passed. WebGL2 lost the context at nearly the same test times as at High with MSAA. Run 53079092639 on commit 7d92ae1ba0 then drew them with only the five standard panes and their instances (the plain casters of 5e96c0dfcf, since reverted). It also lost the context at the same times and with the same blank candidates:

| Test on webgl2, CI Linux SwiftShader | Time | Result |
| --- | --- | --- |
| `colored-shadows-soft`, High with MSAA (run 53030001239) | 12.2 s | E1302; blank candidate |
| `colored-shadows-soft`, Medium without MSAA (run 53062631453) | 12.0 s | E1302; blank candidate, 93.990% of pixels differ from the webgpu reference |
| `colored-shadows-soft`, Medium without MSAA, plain casters (run 53079092639) | 11.9 s | E1302; blank candidate, 93.990% differ |
| `colored-shadows-lamps`, High with MSAA (run 53030001239) | 11.0 s | E1302 |
| `colored-shadows-lamps`, Medium without MSAA (run 53062631453) | 11.3 s | E1302; blank candidate, 94.407% differ, red 160.50 levels |
| `colored-shadows-lamps`, Medium without MSAA, plain casters (run 53079092639) | 10.9 s | E1302; blank candidate, 94.407% differ |

Removing four times the fragment samples and a third of the soft taps, and then five caster templates, did not move the time the context died or the blank picture. The page result held the frame's digests and a blank readback: frame 1's commands were handed to the GPU, and the context was gone before the readback returned pixels. Every other test of the same shards passed; the docs-and-tools job passed. Plain casters also moved the two tests' WebGPU and compatibility pictures by 11.67% and 11.19%, for no gain, so 9fc9db6841 reverted them.

What separates these two scenes from the WebGL2 tests that pass is tinted shadows joined to the soft shadow edges' code in one WebGL2 program:

| Scene on CI's Linux SwiftShader, webgl2 | Tint joined | Soft code joined | Result |
| --- | --- | --- | --- |
| `colored-shadows` (hard sun, no soft edges) | Yes | No | Passed in 3.6 s |
| `soft-shadow-materials` (soft sun, no tint) | No | Yes | Passed in 11.2 s |
| `lamp-soft-spot` and the other soft lamp tests | No | Yes | Passed |
| `colored-shadows-soft` (soft sun) | Yes | Yes | E1302 at 11.9 to 12.2 s |
| `colored-shadows-lamps` (soft spot) | Yes | Yes | E1302 at 10.9 to 11.3 s |

A standard lit WebGL2 program joined with both is 215,326 bytes of GLSL, against 205,276 with the soft code alone and 158,041 with the tint alone, measured by joining a built standard-material program with the engine's joiners. In the soft-joined program the sun's soft-edge functions take 43,791 bytes, the lamps' take 10,945 bytes, and the land-shadow functions 2,975; the largest joined WGSL build measured 176,790 bytes. A Mac's arm64 SwiftShader (LLVM) compiles the joined GLSL and passes (lines below); CI's x86-64 SwiftShader (Subzero) loses its context. Two readings fit the evidence: a GPU work limit on CI's Linux SwiftShader near 10 seconds for one frame, which MSAA, taps and casters do not change because the loss strikes at the limit either way; or a compiler limit in Subzero near the joined program's size. The measurements do not separate them.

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

- `colored-shadows-soft` takes `swiftShaderSwitches: ['preset=medium', 'antialias=preset', 'size=240x135', 'leave-out=area_lights,local_lights,environment,probes,screen_light,screen_reflections,shadow_catcher']`, and `colored-shadows-lamps` takes the same with `leave-out` keeping `local_lights`, whose point and spot lights the scene needs. Medium keeps the 16 taps of each soft edge, the point light's six tiles with the spot light's one inside the atlas's eight, the tint map, the clouds and the physical sky; without MSAA the scene draws FXAA as the presets below Ultra do (D-556) with 512-texel tiles. The quarter-size canvas cuts the fragments drawn to a quarter without dropping a caster or a feature. The leave-out cuts from the shared lit program the lighting kinds that draw nothing in these scenes: area lights, the environment light, probes, screen reflections and the shadow catcher, and local lights in the soft scene, while the lamps scene keeps local lights for its point and spot lights. It also stops the preset's contact shadows (screen_light), which draw by default on WebGL2's Medium; they draw nothing there because the casters write no depth. On a standard lit program with the soft code joined, the soft scene's leave-out takes 164,409 bytes to 150,044, 8.7%; the lamps scene keeps local_lights, so its program drops less. Together they lower the frame's work and the program's size, the two readings the measurements leave open. A Mac's SwiftShader WebGPU run of the soft scene drew its 240 x 135 picture in 22.3 s with all ten casters, the tinted shadows, the soft edges and the cloud shade, and no console error.
- Splitting the soft join by light family was weighed and not built: the joiner adds the sun's and the lamps' soft functions together because every lit shader holds both lookups. Joining only the family a scene asks for would cut the lamps' program by the sun's 43,791 bytes and the soft sun's by the lamps' 10,945 bytes. It needs new preload names, a family filter in the joiner and a pass through the preloads and late code, and the measurements above do not say that size alone is the trigger.
- The demos `water` and `terrain` take `swiftShaderSwitches: ['preset=low']`, as the `ocean` demo already does. Low draws the analytic sky, two shadow cascades and FXAA, and keeps the water, the terrain materials, the shore and the sun's shadows. The image page adds `cloudSteps=0` to both, so they already drew the flat cloud layer before this change.
- `demo-sky.spec.ts` opens the water demo at Low on the software GPU, as it already opened the terrain demo there. The check reads the sky's top band; at Low the analytic sky still reads well above its floor, and the physical sky's first-frame work still runs on the real GPU and on WebGPU and WebGL2 at Medium elsewhere.
- The quarter-size canvas and the leave-out load are not yet confirmed by a CI run. If the next run still loses the context on WebGL2, the two readings are wrong and the alternatives are the family split above, or a documented chromium-swiftshader WebGL2 exclusion for these two tests that the coordinator must rule on.
- The SwiftShader references of the four picture tests are owed to CI's own drawing, since a software-GPU reference comes from CI's Linux SwiftShader alone. The references stay as CI last drew them until a run started with `-f drawn-images=true` draws the lighter scenes. The quarter-size pictures of the tinted shadow tests and the Low pictures of the two valley demos differ from the old references beyond tolerance, so that run fails all four to save their drawings. Accept them with `bun run images:review --ci <run> --accept demo-water,demo-terrain,colored-shadows-soft,colored-shadows-lamps`. The real GPU's references did not change.

## Consequences

- CI's software GPU draws the two tinted shadow scenes at Medium without MSAA, at 240 x 135, with the lighting kinds that draw nothing there left out, and the two valley demos at Low. All ten casters, their soft edges, the tinted lamps and tinted shadows still draw in those runs; the four-times MSAA edges, the 480-pixel frame and the physical sky of the demos draw on the real GPU, in other browsers and on the devices.
- A run started with `-f drawn-images=true` draws these SwiftShader references; its drawings replace the old references through `bun run images:review --ci <run> --accept`. Until then `colored-shadows-soft`, `colored-shadows-lamps`, `demo-water` and `demo-terrain` fail against the old references on SwiftShader, and the two tinted shadow scenes also fail on WebGL2 for the context loss.
- `bun run images:review` treats the tests as lighter on SwiftShader, as `swiftShaderSwitches` beyond the shared switches makes it, so the album's other tiers are not compared with the real GPU's pictures for these tests.
