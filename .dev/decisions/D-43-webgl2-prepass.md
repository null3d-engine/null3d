# D-43: How WebGL2 draws the depth prepass

Status: decided and built. By the owner's decision, every preset draws the prepass on WebGL2 and WebGPU keeps it off, and ties of equal depth keep their rules. On WebGPU, custom materials that keep their vertices share the depth template. Open: the cause of the hidden pixel cost on the iPad's WebGL2, the time that the shared depth pipelines save on phones, and the image tests of the shared depth template on a real GPU: so far only SwiftShader has drawn them. Tasks: M2-R2 and M2-R22.

Summary: WebGL2 draws the prepass with each shading pipeline's own vertex shader and a fragment shader that writes nothing. A depth-only program gives other depths in Chrome on a Mac, and the shadows test loses 57.8% of its image. Every preset draws the prepass on WebGL2, as Apple GPUs shade hidden pixels in S4 without it, and the prepass restores their early rejection. On WebGPU, a custom material without a vertex offset draws its depth with the depth template, which takes 18 of the 76 pipelines out of Skyway's first frame at High.

## Question

The depth prepass draws the opaque objects' depth first. The opaque pass then shades only where its depth equals the prepass's depth. WebGPU draws the prepass with the shadow depth template's build, a program of its own. On WebGL2 in Chrome on a Mac, that program makes the shadows image test lose most of its ground (M1-A7). Why do the two programs give different depths, and how should WebGL2 draw the prepass?

## Rule

- Each prepass image test gives the same image as its test without the prepass, on every GPU tier, on a Mac's GPU and on SwiftShader.
- The prepass works on every WebGL2 driver without a check of the GPU's name (hard rule 14).
- No extra fragment work in the prepass, which would remove its purpose.
- No per-frame allocation, and no growth of the shader files that a page downloads.

## Data

### What goes wrong

The shadows test with the prepass on WebGL2, drawn with the depth template's prepass build, against the image without the prepass:

| GPU | Pixels that differ |
| --- | --- |
| Chrome 154 on a Mac (ANGLE on Metal, Apple M5 Max) | 57.8% |
| SwiftShader (CI's software GPU) | Within the tolerance: the test passes |

On a Mac, the ground draws in blocks of about 32 pixels. Some blocks are empty, some striped along lines of equal depth, and some whole. The test for equal depth fails wherever the two depths differ by a rounding step. The cubes, which the near plane does not cut, draw correctly.

The GLSL of the two programs computes the position with the same calls in the same order. Both declare `invariant gl_Position`. The `WEBGL_debug_shaders` extension shows the Metal code that ANGLE writes. It is the same for both positions, and marks each one `[[invariant]]`. Still, Apple's shader compiler gives the two programs different positions. The shading program also passes the relative position to its fragment shader, and the depth-only program does not. So the compiler likely arranges the math in a different order in each program.

### Options

Each built option drew the shadows test in Chrome on a Mac.

| Option | Shadows test, pixels that differ | Fragment work in the prepass | Other cost |
| --- | --- | --- | --- |
| (a) The depth template's prepass build | 57.8% | None | None |
| (b) The shading program itself, with color writes off | Within the tolerance | The whole shading of every pixel, twice | The prepass would cost more than it saves |
| (c) The shading pipeline's own vertex shader, linked with a fragment shader that writes nothing | 0 (none, bit for bit) | None | One more program per shading pipeline |
| (d) A test for nearer-or-equal depth with a small bias, in place of equal depth | Not built | None | Surfaces closer than the bias shade too, so the images would differ |
| (e) A `PREPASS` build of every mesh template in the shader build | Not built | None | The GLSL files grow by the vertex shaders of every template again |

### Option (c) on every prepass test

The prepass image tests draw seven scenes: shadows, masked cards, decals with a depth bias and see-through objects. The others are an orthographic camera whose near plane cuts a slab, S2, and skinned characters with shadows. Each image was compared with its test's image without the prepass, pixel for pixel.

| GPU | WebGL2 | WebGPU | Compatibility mode |
| --- | --- | --- | --- |
| Chrome on a Mac's GPU | 0 pixels differ in all seven | 0 in all seven | 0 in the first six |
| SwiftShader | 16 edge pixels in the orthographic test, 0 in the other five | 18 edge pixels in the orthographic test, 0 in the other five | 18 edge pixels in the orthographic test, 0 in the other five |

The skinned scene was compared pixel for pixel on a Mac's WebGL2 and WebGPU tiers only. Elsewhere it passes its tolerance.

Two more prepass copies cover the depth debug view and a background texture. Both pass their tolerances on every tier and both GPU sets. A run of the whole image manifest with `NULL3D_SWITCHES=prepass=on` on a Mac's GPU covers two more cases:

- The debug views replace every material with their own template, which has no `PREPASS` build. So the WebGL2 backend reads the bit on the debug view template as on the mesh templates, or the frame fails. On WebGPU the debug view's position is invariant, as in every other mesh template. Without that, the depth view differs in 2.1% of its pixels with the prepass.
- The background texture draws after the prepass's meshes in the same render pass, so a vertex buffer is still bound. The WebGL2 backend ignores that buffer for a draw that makes its own vertices, as WebGPU does.

The same run shows one difference that every depth prepass has. The depth precision test puts two surfaces at exactly the same depth, and expects the one drawn first to win. With the prepass, both pass the test for equal depth, so the one drawn last shows, on all three tiers. The docs page `concepts/quality-presets` names this case.

The orthographic test's edge pixels lie along one edge of the slab, and WebGPU's prepass shows them too. All seven tests pass their tolerances on every tier and both GPU sets.

### Cost

`bun run bench:run --scenes s2 --pages null3d-webgl2,null3d-webgl2-prepass,null3d-webgpu,null3d-webgpu-prepass --runs 5 --seconds 5`, Chrome 154 on a MacBook Pro M5 Max (run `target/bench/20261003-235529-bench`). The pages took turns. Other helpers used a Mac during the run.

| Measure | WebGL2 | WebGL2 with the prepass | WebGPU | WebGPU with the prepass |
| --- | --- | --- | --- | --- |
| Busiest thread, ms per frame | 0.27 | 0.28 | 0.23 | 0.22 |
| Render worker, ms per frame | 0.075 | 0.080 | 0.145 | 0.150 |
| GPU time, ms per frame | No timer | No timer | 0.28 | 0.40 |
| Draw calls | 101 | 201 | 101 | 201 |

With the prepass off, option (c) costs nothing. The command `bun run bench:run --compare <base>,. --scenes s2 --pages null3d-webgl2 --runs 10 --seconds 5` compares it with the build without it. The busiest thread takes 0.273 ms and 0.275 ms (+1.8%), within the noise of S2's short frames. A run of 6 rounds can flag +6.5%, as its runs vary from 0.215 to 0.355 ms on both sides.

S2's figures on the phones and the iPad are not measured. The device figures below come from S4.

## Decision

WebGL2 draws the prepass with option (c). The pipeline key keeps the shading pipeline's template, permutation bits and vertex format, and adds the `PREPASS` bit. It takes the pair's faces and depth bias, with no color writes. The WebGL2 backend links the vertex shader of the template's build without the bit with a fragment shader of one empty `main`. WebGPU keeps option (a), which gives identical images there.

Option (c) gives identical images on every GPU that ran it, and it relies on no invariance across programs. It adds no fragment work and no shader source to download. Its one cost is one more program link per shading pipeline, when the scene's structure first needs it. Option (b) costs the prepass's purpose, (d) changes images, and (e) grows every GLSL file.

The same rule covers skinned meshes on WebGL2. Their skinning lives in the vertex shader, so the prepass skins them exactly as the opaque pass does.

## Custom materials and sprites

The depth template places vertices as the engine's mesh templates do. A custom material's vertex offset can move them, and a sprite turns its quad to face the camera. So the depth template cannot draw their depth. Ambient occlusion (M2-F2) reads the prepass's depth. An object without prepass depth casts no occlusion, and takes the occlusion of the surface behind it. The `ao-custom` image test checks this: a sphere whose custom material swells it in bands leaves a dark ring on the floor beneath it.

Each kind of pair draws its prepass depth in one of two ways:

| Pair | WebGPU | WebGL2 |
| --- | --- | --- |
| The engine's own mesh materials, opaque | The depth template | Its own vertex shader |
| A custom material with no vertex offset, opaque | The depth template | Its own vertex shader |
| A custom material with a vertex offset, or a full shader | Its own vertex shader | Its own vertex shader |
| A masked custom material whose WGSL names the mask | Its own mask build | The mask entry of its shading build, or none where it reads the scene's depth |
| A masked or fading pair of the standard and basic materials | The mask entry of its shading build | The mask entry of its shading build |
| A sprite or a displaced material | Its own vertex shader | Its own vertex shader |

Where a pair draws with its own vertex shader, WebGPU builds the pipeline from the template's build without the `PREPASS` bit, with a fragment shader that writes nothing (`ownPrepass` in `gpu/webgpu/pipelines.ts`). Its prepass bundle binds the frame group and the material's maps' group for these pairs, as the shading does. WebGL2's prepass binds the material's textures too, since a vertex offset can read them: the `custom-textures` test lifts a plane by a texture's heights. Without that binding, `custom-textures` differs in 1.85% of its pixels on a Mac's GPU. With `NULL3D_SWITCHES=prepass=on`, every custom material and sprite image test matched its references on every tier, on a Mac's GPU: 36 tests. That run came before custom materials shared the depth template on WebGPU, so it does not cover the shared template. The custom textures test is among the prepass copies of the image tests, so every image run checks this case.

### Why a custom material without an offset shares the depth template

A custom material's pipelines are the slowest that a phone builds, and a scene has one set for each material. Its own prepass pipeline compiles its whole module again for a position that the depth template already finds. GPU occlusion culling asks for another in the occluders' pass. The shared pipeline depends only on the vertex format, the faces and the depth bias, so most custom materials add none.

The opaque pass needs the same depth to the last bit. No compiler promises that for two shaders that only look alike, so the two share the position code itself:

- **The same steps.** A custom material's WebGPU vertex shader and the depth template's call the same library functions in the same order: `find_instance`, `mesh_position`, the skinning, `relative_position` and `clip_of`. The material's own WGSL enters the vertex shader only through a vertex offset, so without one nothing of the sketch's touches the position.
- **The same promise.** Both mark the position `@invariant`, as the engine's own mesh templates do. Those share the depth template on WebGPU already, with 0 pixels of difference in the table above, and a custom material's vertex shader comes from the same file as theirs (`lit.wgsl`).
- **A test that holds it.** `crates/null3d-shaders/tests/position.rs` reads the position's steps out of the WGSL that the shader build writes for both, with every function that they reach. It fails when one shader has a step that the other lacks.

`DrawKey::draws_own_depth` decides, from what `SceneSettings::custom_depth` reads from the material. A pair on a mesh of leaf cards keeps its own build, because the depth template has no build for opaque leaf cards.

Each depth draw waits for the pipeline that shades the same surface. An object with a new material can come in play, and the shared depth pipeline is often there long before the material's own. The first version of this change drew the depth at once. On SwiftShader, a box then left a hole of 4,501 pixels, its whole shape, until its pipeline was built. So `SetPipeline` can name a second pipeline, and the WebGPU backend skips the draws while either one still builds. The object is absent until then, and what lies behind it shows. The engine's own materials gain the same wait. The `late-material` test holds it.

WebGL2 keeps every pair's own vertex shader. Its invariance fails across programs on ANGLE's Metal back end, as [What goes wrong](#what-goes-wrong) shows.

The first frame's pipelines on core WebGPU, with each custom material's own depth pipelines against the shared one, on SwiftShader. A page's stored pipeline list gives each count, so they hold on every GPU with the same preset:

| Scene and preset | Own depth pipelines | Shared | Fewer |
| --- | --- | --- | --- |
| Skyway at High | 76 | 58 | 18 |
| Creek at High | 50 | 46 | 4 |
| Skyway at Medium and at Low | 56 | 47 | 9 |

Skyway has 11 opaque custom materials in its first frame, and its ambient occlusion asks for the prepass at every preset. At High, each material has a pipeline for the prepass and one for the occluders' pass. Ten of the materials have no vertex offset, so 20 custom pipelines go. Two of the depth template come, for a vertex format that no standard material drew. Low and Medium have no occluders' pass, so 10 go and one comes. A scene that asks for neither pass gains nothing. The time that the change saves on a phone is not measured.

A custom shader that discards pixels or writes its own depth stays out of the prepass on both paths, unless its material says `discards: false`. The fragment shader that writes nothing would fill its holes, and nothing would then shade them.

Line batches stay out of the prepass on both paths. Their fragment shader cuts out the round caps and the dashes. The prepass's fragment shader cuts nothing out, so it would write depth where the line draws nothing ([D-46](D-46-wide-lines.md)).

## Consequences

- `Prepass` in `crates/null3d-render/src/pipelines.rs` names the two ways, and each frame builder picks its own. The WebGL2 builder's prepass replays the opaque pass's calls first, from the same index list, draw records and frame group. It leaves out the draws without a prepass pipeline.
- `buildPermutation` in `packages/engine/src/gpu/webgl2/programs.ts` reads the `PREPASS` bit on a mesh template. The GLSL files hold no `PREPASS` builds of the shadow depth template.
- `depthPrepass` works on both paths. Every preset turns it on for WebGL2 and leaves it off for WebGPU ([The prepass on WebGL2 at every preset](#the-prepass-on-webgl2-at-every-preset)).
- The prepass image tests run on all three tiers. The bench pages that end in `-prepass` time it in turns with the pages without it.
- The docs pages `concepts/quality-presets`, `concepts/backends`, `concepts/render-graph`, `concepts/architecture`, `api/engine`, `api/quality` and `guides/performance`, and the develop skill, describe the prepass on both paths.

## The prepass on WebGL2 at every preset

By the owner's decision, every preset draws the depth prepass on WebGL2, on every device. WebGPU and its compatibility mode keep it off on every preset. The `depthPrepass` option of `createEngine` and the `?prepass=` switch replace the preset's choice on each path.

### Why WebGL2 is slow on the iPad without the prepass

On the owner's iPad Pro 11-inch (2018, A12X Bionic), WebGL2 without the prepass is slow in S4 at every preset. It takes about three times WebGPU's GPU time per pixel. Apple GPUs remove hidden surfaces before they shade (HSR), so each pixel is normally shaded about once. In S4 on WebGL2, hidden pixels are shaded, and a depth prepass restores their early rejection. The prepass's gain is measured below. The cause on the iPad is not confirmed.

What is measured:

- Safari and Chrome draw WebGL2 on Apple hardware through ANGLE's Metal backend. On every Apple GPU, ANGLE writes an all-enabled sample mask in each fragment shader that uses derivatives. With MSAA it writes one in every fragment shader (`AddSampleMaskDeclaration` in `TranslatorMSL.cpp`, `ANGLEWriteHelperSampleMask` from `DisplayMtl.mm`, `ANGLESampleMaskWriteEnabled` in `ProgramPrelude.cpp`). ANGLE counts every implicit-level texture read, such as `texture()`, as a derivative (`UsesDerivatives` in `ParseContext.cpp`).
- The workaround is deliberate. Apple GPUs merge neighbouring triangles of a draw, which gives wrong derivatives along their shared edges (Mesa commit `c12153cd`). On an M5 Max with macOS 26.6.2, native Metal without the mask still picks wrong mip levels near a shared edge.
- On the M5 Max, a shader that writes the sample mask costs what a never-taken `discard` costs. A native Metal test drew full-screen opaque layers. Against one layer, the mask cost 1.1x at 16 layers, 2.3x at 32 and 4x at 64. Plain shaders stayed at 1.0x to 1.25x. In Chrome on a Mac, turning ANGLE's `writeHelperSampleMask` off halved the GPU time of a 32-layer page's derivative rows. WebGPU in Chrome on a Mac showed the same split (2.2x at 32 layers).
- On the iPad's A12X, WebGPU in Safari lost HSR for any shader that writes the sample mask. There 16 layers cost 15.8x to 16.2x one layer, as `discard`, depth output and blending did. Plain shaders and implicit-level reads cost 1.0x.
- But on the same iPad, a standalone WebGL2 page in Safari kept HSR. Its derivative modes (none, `texture()`, `fwidth()`) changed the time by 0 to 4%, with 4x MSAA too. Blending, a real HSR loss, cost 20x to 38x there (run `20261007-084504-angle-repro-heavy`). So ANGLE's sample mask, as that page exercises it, does not explain S4's loss on the iPad.
- Open lead: something in null3D's own generated WebGL2 shaders, such as `gl_FragDepth` writes, `discard` or alpha to coverage, may make them punch-through. That check is not done yet.
- A test build without derivatives in the engine's shaders gives 60 fps at Low but nothing at Medium (16.1 fps). That test also removed shading work, so it does not isolate a cause.
- Apple documents only `discard` and depth writes as things that reduce HSR. The sample mask's effect is measured, not documented.

The prepass works whatever the cause: its opaque pass shades only where the depth equals the prepass's, so early depth rejection skips the hidden pixels.

### Figures

S4 on the owner's iPad Pro 11-inch in Safari, the governor off, `?render=main`, 20-second runs with 90-second rests. Two rounds ran in reverse order at Low, and one round at Medium.

| Run | Low, frames per second | Medium, frames per second (frame time) |
| --- | --- | --- |
| WebGPU | 60.0 and 60.0 (GPU 10.18 ms) | 59.3 (GPU 14.73 ms) |
| WebGPU with the prepass | | 57.1 (GPU 18.60 ms) |
| WebGL2 | 38.5 and 37.5 | 17.3 (57 ms) |
| WebGL2 with the prepass | 60.0 and 60.0 | 37.1 (27 ms) |
| WebGL2 with derivatives taken out | 60.0 | 16.1 (61 ms) |
| WebGL2 with the pixel ratio at 1 | 60.0 and 60.0 | |
| WebGL2 with unlit materials | 60.0 and 60.0 | |
| WebGL2 with half precision | 37.4 and 37.0 | |
| WebGL2 with 8-bit color | 35.7 and 35.6 | |

| Runs | Names |
| --- | --- |
| The Low set | `20261007-030718-bench` to `20261007-040019-bench` |
| Low with derivatives out | `20261007-040356-bench` |
| Medium, and with derivatives out | `20261007-040637-bench`, `20261007-040914-bench` |
| Medium with the prepass, WebGL2 and WebGPU | `20261007-042807-bench`, `20261007-043049-bench` |
| WebGPU at Medium without the prepass | `20261006-010647-bench` |

Half precision and 8-bit color change nothing, so the cost is not in the shading math or the target format. The derivatives switch is a test build only: it made `dFdx`, `dFdy` and `fwidth` give zero, and read every texture at level 0.

The prepass's cost where the GPU removes hidden surfaces itself comes from BrowserStack's Galaxy S25 and Pixel 9 in Chrome. S4 ran with and without it, in two rounds in reverse order (runs `20261007-041042-bench` to `20261007-050909-bench`).

| Device | Frame rate | WebGPU GPU time with the prepass | WebGL2 |
| --- | --- | --- | --- |
| Galaxy S25 | 30 fps in every run, the screen's rate | +0.1 ms at Low (7.34 to 7.44 ms), +0.35 ms at Medium (12.26 to 12.62 ms) | CPU time 0.86 to 0.98 ms either way. No GPU timer |
| Pixel 9 | 59.4 to 60.1 fps in every run | No change above the noise: Low 7.18 against 7.05 ms, Medium 9.08 against 8.95 ms | CPU time 3.13 to 3.49 ms, with no pattern. No GPU timer |

On WebGPU, the prepass costs 0.1 to 0.35 ms on the S25 and nothing measurable on the Pixel 9. It costs about 4 ms at Medium on the iPad. So WebGPU keeps it off. On WebGL2 on Android, both phones held their frame caps with it. The render worker's CPU time did not change. The prepass doubles WebGL2's draw calls, as in S2 above.

### Options for the presets

- (a) The prepass on for WebGL2 at every preset, and off for WebGPU (chosen). It fixes Low and Medium on the iPad, and the images stay the same: the prepass image tests above match their images without it. Its costs are the doubled draw calls and a second pass over the vertices.
- (b) Take derivatives out of the WebGL2 shaders. Rejected. It fixes only Low and below, as MSAA writes the sample mask in every shader from Medium up: Medium drew 16.1 fps with it. It also changes the look. The highlight softening measures the normal's change across the pixel, and has no equal without derivatives. Texture reads would need gradients from ray differentials, which match only where the tangent frame is exact.

Option (a) ran on the same iPad after a heat check at 60 fps (commit `ad8cc15b6`, runs `20261007-074151-bench` to `20261007-080409-bench`). Each figure is round 1, then round 2 in reverse order.

| S4 on WebGL2 | Frames per second | CPU time per frame |
| --- | --- | --- |
| Low, the prepass by default | 60.0 and 60.0 | 0.94 ms |
| Low with `?prepass=off` | 37.4 and 35.9 | 1.38 ms |
| Medium, the prepass by default | 37.0 and 36.7 | 1.82 ms |
| Medium with `?prepass=off` | 16.8 and 16.8 | 4.31 and 4.35 ms |

### Ties of equal depth

The prepass changes which surface wins where two opaque surfaces have exactly the same depth.

| Path | Opaque pass's depth test | Winner of a tie |
| --- | --- | --- |
| WebGPU and compatibility mode (prepass off) | `greater` in reversed depth (`depthCompare` in `gpu/webgpu/pipelines.ts`) | The surface drawn first |
| WebGL2 without the prepass | `GREATER`, or `LESS` in the standard depth mode (`nearerPasses` in `gpu/webgl2/backend.ts`) | The surface drawn first |
| Either path with the prepass | The prepass draws with the test above, and the opaque pass then tests `equal` and writes no depth (`DrawKey::after_prepass`) | The surface drawn last |
| three.js | `LessEqualDepth` by default | The surface drawn last |

- The prepass changes no picture that the image tests cover. With the prepass on by default, all 230 WebGL2 image tests passed in Chrome on a Mac's GPU, against the references drawn without it. The prepass copies drew with `?prepass=off`, and they passed too.
- So, by default, WebGL2 and WebGPU disagree on ties, and WebGL2 agrees with three.js. The depth precision test's tie tile shows the flip on every path with `?prepass=on`.
- The draw order behind "first" and "last" is the engine's own: the opaque pass draws in pipeline and mesh order, not in the scene's order. So no page can choose the winner of a tie on either path. The docs tell users to give such surfaces a depth bias.
- Objects that stay out of the prepass (alpha-masked, blended, lines, materials that skip depth writes) draw with the strict test against the prepass's depth. A masked surface at exactly the depth of a prepass surface therefore always loses, where without the prepass the draw order decides.
- No engine feature depends on a tie. Decals and ground markings use the material's `depthBias`, which the prepass keeps (the `depth-bias` image test matches with the prepass). The transparent pass, sprites and lines test against the same nearest depth with or without the prepass. Outlines draw their mask in a pass of their own. Only the depth precision page's tie tile tests a tie, and that page turns the prepass off.
- Making the paths agree would mean `greater-equal` (`LEQUAL` in the standard mode) in the opaque pass without the prepass, on both paths. Every path would then show the surface drawn last, as three.js does. That changes WebGPU's images wherever surfaces tie, and the depth precision page would draw its nearer surface first.
- By the owner's decision, ties keep these rules. WebGL2 with the prepass shows the surface drawn last, and WebGPU shows the surface drawn first. The depth tests stay as the table gives them. Overlapping surfaces should use a depth bias. The user docs say that an exact tie has no defined winner, and that the winner may differ between GPU paths.

### Consequences of the prepass on WebGL2

- The preset table (`quality/presets.ts`) takes a `webgl2` row of values where WebGL2 differs. Only `depthPrepass` has one. `presetValue`, `presetSettings` and `checkedSettings` take the GPU path, and the docs table prints WebGL2's value beside the others.
- GPU occlusion culling stays WebGPU-only, so the prepass turns nothing off on WebGL2. Ambient occlusion and software occlusion culling work with it.
- Two opaque surfaces at exactly the same depth show the one drawn last on WebGL2 by default. The depth precision page turns the prepass off, as its tie tile counts that case.
- The prepass image copies draw on WebGL2 with `?prepass=off`, and on the WebGPU tiers with `?prepass=on`. Each must match its test's image.
- Each opaque pipeline on WebGL2 comes with its prepass pipeline, and each opaque draw draws twice. The first frame and an object's warm-up build the prepass pipelines too, so play builds none: the warm-up check passed every other condition with them. Its counts on WebGL2 are twice the scene's pipelines plus the final pass's, and 2 for an added object. The scene test expects twice the opaque draws.

### Open

- S4 at Medium on WebGL2 still takes about 27 ms per frame on the iPad, against WebGPU's 15 ms. The MSAA resolve and the 5 x 5 shadow filter are the likely costs. A task of its own measures and fixes them.
- The cause of the hidden pixel cost on the iPad's WebGL2 is not confirmed. The open lead is a check of the generated WebGL2 shaders for `gl_FragDepth` writes, `discard` and alpha to coverage. Record the cause here when it is found.
- The owner reported ANGLE's helper sample mask as [WebKit bug 326660](https://bugs.webkit.org/show_bug.cgi?id=326660) and as [ANGLE issue 570876469](https://issues.angleproject.org/issues/570876469). Its cost is measured on a Mac. The reports ask for a cheaper fix that keeps HSR, as the workaround itself is correct. Both are open. WebKit bug 234006, an MSAA slowdown under ANGLE's Metal backend with no known cause, may be related.
