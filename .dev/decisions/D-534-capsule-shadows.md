# D-534: Capsule shadows over the screen texture's occlusion

Status: decided and built; the picture tests pass on WebGPU, compatibility mode and WebGL2, with ambient occlusion, bounce light and contact shadows, a body slab at the capsule's feet and a blended sheet beside it. A GPU timing of the pass on a real device is pending: the GPU check's benchmark pages draw no capsules. Task: soft shadows under people.

Summary: A scene gives capsules for its people, and one instanced pass after ambient occlusion's denoise step darkens the first channel of the screen texture wherever a capsule hides the sky. The pass blends with the smaller of its value and the target's and writes only that channel, so the shade counts once beside ambient occlusion. It draws on every preset, runs without ambient occlusion where float targets exist, and adds no pass, pipeline or shader variant to a scene without capsules.

## Question

A person in shade stands on ground that only ambient occlusion and contact shadows darken, so the person seems to float. How does the engine draw the soft dark patch under a person without changing any material shader, without darkening the sun's light a second time, and without costing a scene that has no people?

## Rule

- The patch darkens the ambient and bounce light alone. The sun's direct light, which the shadow map handles, is unchanged, so a sunlit scene with no ambient light shows no change to the byte.
- The patch is darker beside the capsule and fades smoothly to nothing at its reach, with no hard edge.
- Where ambient occlusion already darkens the same surface, the shade counts once: the occlusion factor is the smaller of the screen's and the capsule's, not their product.
- A person does not darken their own body: the hidden share fades in from nothing at the capsule's surface over a margin of 8 cm. The ends of the segment are the centres of the end spheres, so a standing person's bottom end stands about its radius above the ground, its sphere rests on the ground and covers the feet.
- A scene without capsules adds no pass, no pipeline and no shader variant. The shader loads on first use.
- The pass draws on all three GPU paths and on every quality preset, with or without ambient occlusion.

## Data

The picture tests (`tests/image/capsule-shadows.spec.ts`, sketch `tests/pages/sketches/capsule-shadows-sketch.ts`) draw a plain floor in ambient light alone with one upright capsule of radius 0.25 m, its bottom end 5 cm above the radius. Each row gives the patch's darkest pixel in levels of the mean channel out of 255, the pixels it darkens by more than one level, the largest step between neighbouring pixels, and the darkest pixel that touches unchanged floor.

| Tier and preset | Darkest | Changed pixels | Largest step | Rim |
| --- | --- | --- | --- | --- |
| WebGPU, High | 11.0 | 3,297 | 2.7 | 3.0 |
| WebGPU, Low | 11.0 | 3,287 | 2.7 | 3.0 |
| Compatibility, High | 11.0 | 2,411 | 2.0 | 2.0 |
| Compatibility, Low | 11.0 | 3,730 | 2.7 | 3.0 |
| WebGL2, High | 10.0 | 2,410 | 2.0 | 3.0 |
| WebGL2, Low | 10.0 | 2,405 | 2.0 | 2.7 |

With the bottom end at the radius, so the end sphere rests on the floor like Island's people, the patch's darkest pixel is 9.3 levels on WebGPU, 9.0 in compatibility mode and 8.0 on WebGL2, across 2,255 to 3,147 changed pixels, with a largest step of 3.0 to 3.3 levels and a rim of 3.0 to 3.3. A 0.3 m square slab whose top stands 0.08 m above the floor, like a person's shoes inside the bottom sphere, has 196 interior pixels and none changes by more than two levels on any tier.

The same tests show the picture unchanged to the byte with a sun and no ambient light, and with a scene that has no capsules or a strength of 0. With a wall whose pixels the capsule's box covers but which faces away from the capsule, and with the capsule far above the floor, no pixel changes by more than two levels, a rounding difference at the box's edge. A cap of two levels, one channel at a time, shows a patch would fail it: the patch takes up to 11 levels across thousands of pixels. The frame-graph test `capsule_shadows_run_after_the_denoise_step_and_only_with_capsules` checks that a scene without capsules declares no capsule pass, asks for no capsule pipeline, and adds no upload bytes.

The blend's rule, with ambient occlusion on: at a surface where ambient occlusion leaves an ambient share of a and a capsule hides h of the sky, the capsule writes c = 1 - h, clamped to 0 to 1. Multiply blending gives a * c, so a = 0.5 and h = 0.3 give 0.35 and count the feet's shade twice. The smallest blend gives min(a, c) = max(a * c, min(a, c)), so the same place keeps 0.5. The AO-on test draws a wall whose base darkens the floor with ambient occlusion, and a capsule standing in front of that wall. In 984 to 1,041 overlap pixels where each darkens by more than four levels, the combined darkening passes the darker of the two by 0.02 to 0.03 levels, against 6.1 levels of the smaller; where ambient occlusion alone darkened by more than six levels, the capsule changed none of 11,569 to 11,693 pixels. With a product blend planted on both backends, the excess rose to 6.6 levels against 8.3 and the test failed on every tier. The AO intensity test shows the capsule's patch at half intensity is 5.0 to 5.3 levels against 10.0 to 11.0 at full, and a flat floor at intensity 0 changes nothing to the byte. A sunlit scene with bounce light and contact shadows stays unchanged to the byte, so the first-channel write mask keeps the depth, reflection length and contact shadow that the denoise wrote. A blended sheet beside the capsule draws the same to the byte on all three tiers; with the old WebGL2 blend state planted, its 10,839 interior pixels changed by up to 64 levels.

The core WebAssembly files measured on the merged shared head `5e4dbfc3b6` in `bun run build`: threaded WebGPU 544,045 bytes after Brotli (531.3 KB, 99.3% of its 535 KB budget, 3,795 bytes spare) and threaded WebGL2 535,548 bytes (523.0 KB, 99.1% of 528 KB, 5,124 bytes spare); single WebGPU 542,837 bytes and single WebGL2 534,923 bytes. Against the shared base commit `273023ead3` the threaded cores grew by 1,700 bytes on WebGPU and 1,744 on WebGL2, 0.3%, and the single-threaded cores by 1,253 and 2,128 bytes; no measured file grew by the 2% the size check limits. The capsule shader's builds are first-use files of their own (`js/shaders-capsules-wgsl.js` and `js/shaders-capsules-glsl.js`), so a page without capsules downloads none of it.

## Look

One capsule per person at radius 0.25 m, reach 1.5 m, strength 0.6, on the first try from the design note, softens the ground and the walls around the capsule without turning the floor black. Its darkest pixel hides about three tenths of the ambient light, less than a full occlusion, as a person hides part of the sky. The patch has no edge at its reach: the largest step between neighbouring pixels is 2.0 to 2.7 levels out of 255 against six chosen as the limit, rising to 3.3 where the bottom sphere rests on the floor and its 8 cm self-margin spreads the rise. The floor is unchanged where the patch ends. Island's people stand on this resting placement. This record has no side-by-side against a person model; the demo's people are the next check.

## Decision

1. **Capsules ride the screen texture after the denoise.** The opaque pass already reads ambient occlusion's result, so darkening the first channel of its last target reaches every material with no shader change. The last target's other three channels stay untouched through the write mask and the blend.
2. **The capsule pass uses the smallest blend, not multiply.** Ambient occlusion and the capsule both see the shade at a person's feet. The smaller of the two factors counts it once; the product would darken the feet twice, which the AO-on picture test shows on every tier. A strength of 0.6 keeps the patch weaker than full black even where the capsule touches the floor.
3. **It runs on every preset, with or without ambient occlusion.** The screen steps' depth copy and horizon step run for capsule shadows alone when ambient occlusion's scale is 0. Their denoise writes an occlusion of 1, and the capsule's factor becomes the channel as it is. This costs the steps on Low and Medium only in scenes that give capsules; the opaque pass then reads the screen texture with the grid the frame values give.
4. **One instanced draw per capsule, one box per instance covering its reach.** Each box's fragment reads the depth copy and the horizon normal at half size, finds the capsule's nearest point, and writes the share of the sky that the sphere of its radius hides at that distance, faded in from nothing at the capsule's own surface over an 8 cm margin and out to nothing at the reach. Pixels outside every box cost nothing. The segment's ends are the end spheres' centres; the docs tell a sketch to place a standing person's bottom end about its radius above the ground.
5. **The strength lives in the capsule pass, the AO intensity scales the channel as a whole.** Where ambient occlusion draws, its intensity mixes the channel toward 1, and the capsule rides inside that mix. With ambient occlusion off, the frame values give the channel full strength. The docs and the Scene docstring say so.
6. **The scene keeps the capsules' array in the core's memory.** `scene.setCapsuleShadows(capsules, count)` copies records into a store that holds them until the next call, so a moving scene fills a typed array and allocates nothing. `scene.setCapsuleShadowStrength(strength)` sets the one strength setting, and raising it above 0 after capsules were given preloads the shader. The capsules upload relative to the camera in 64-bit floats, as the debug lines do.
7. **Off where the device or page cannot read the screen texture.** Without float render targets on WebGL2 the pass has no target to draw into, and with `'screen_light'` left out the materials read no occlusion. Both keep the shadows off and development builds warn once.

Rejected:

- **A material shader change.** It would touch every lit build, and custom materials would need the code too.
- **Multiply blending.** It counts the same shade twice at the feet: the AO-on picture test measures 6.6 levels over the darker of the two with a product blend, against 0.03 with the smallest blend.
- **A hard margin around the capsule's own surface.** A capsule resting on the floor stepped 7.7 levels where its surface met the floor; the smooth 8 cm fade makes the rise soft.
- **A separate target and an opaque pass read.** It adds a texture and a read to every lit pixel, where the existing screen texture already carries what the pass needs.
- **Capsules on every preset through a second ambient occlusion step.** The steps already run the depth copy and horizon normals for contact shadows and bounce light; sharing them costs less code and no new target.

## Consequences

- `scene.setCapsuleShadows` and `scene.setCapsuleShadowStrength` are in the Scene API. `docs/concepts/post-processing.md` and `docs/api/scene.md` describe them, and the skill tables name the calls.
- The frame graph gains a capsule pass, a pass role and a scope, and the draw list gains a smallest blend flag, a first-channel write mask flag, a capsule template and a layout.
- The WebGL2 backend restores GL's blend equation when a draw leaves the smallest mode, including a draw that turns blending off, so later blended surfaces keep normal blending.
- Island's traffic gives one capsule for each person in view near the camera, with its bottom end one radius above the ground and none past 60 m; the strongest capsule patch keeps its shade on a surface already shaded by ambient occlusion.
- The core grew by its Rust pass and store code. The shader's two builds load on first use.
- The GPU check's benchmark pages draw no capsules, so their timing line covers the engine without the pass; a real-device timing of a capsule scene is not yet measured.
