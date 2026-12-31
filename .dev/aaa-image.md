# Camera, final image and art direction

This guide compares null3D with large games in the last steps of a picture. These are exposure, color, lens effects, clean edges, frame pacing, camera work and art direction. It also gives a checklist for judging a screenshot.

These techniques are not optional. Apply every one whose subject the scene contains, wherever the engine and the platform can run it. Only a preset or the quality control switches one off, at runtime, when the measured frame rate requires it.

null3D has most of the final-image effects. It lacks wide color, and tools that studios use to judge a picture.

The [technique review](technique-review.md) and the [gaps guide](gaps.md) already cover some of this ground. This guide links to them for these topics:

- Bloom, FXAA, spatial upscaling, dither and grading in other engines: [Output and post-processing](technique-review.md#output-and-post-processing).
- Color above the 16-bit limit: [HDR overflow and exposure](technique-review.md#hdr-overflow-and-exposure).
- Edge smoothing on Low and FXAA's edge search: [Where null3D's method falls short](technique-review.md#where-null3ds-method-falls-short).
- Browser support for GPU features: [Browser GPU features](technique-review.md#browser-gpu-features).

The [AAA rendering guide](aaa-rendering.md) sums up this guide and its three companions.

## How to read the tables

- "In null3D" describes the code in this repository. "None found" means that a text search of the packages, crates, docs and examples has no hit.
- A game or engine with a link is one that the linked source names. "Common" marks general practice, with no source.
- "State" uses the words of [the AAA rendering guide](aaa-rendering.md#the-state-of-each-technique).
- Costs with a link come from that source, on that source's hardware. A cost without a link is a judgment.
- "Value" is a judgment.

## The most valuable gaps

The order weighs what a viewer sees against the size of the work. It is a judgment.

| Rank | What the engine lacks | What it would gain |
| --- | --- | --- |
| 1 | Leaf cover kept in small mips | Far trees stay full. A step in the asset tool can do it |
| 2 | False color and a histogram for exposure, and a scene with a gray ball and a chrome ball | Bad light and bad materials stop looking the same |
| 3 | Wide color | Red leaves and blue sea go past sRGB |
| 4 | A blend between fixed steps | Motion looks even at a good average rate |
| 5 | A compensation curve, and metering from light | Pale gravel or dark moss stops pulling the exposure |
| 6 | A sharper temporal resolve | Leaves stay calm in motion with no smear. [D-206](decisions/D-206-temporal-resolve.md) says what it must pass |

Two habits give more than any of these. Review named views in gray, each with one subject. Then put each one beside a photograph, with the [checklist](#screenshot-checklist).

## Tone, exposure and color

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ACES curve | Soft highlights and strong contrast | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/color-grading-and-the-filmic-tonemapper-in-unreal-engine) | Yes: `aces` in [tonemap.wgsl](../crates/null3d-shaders/wgsl/lib/tonemap.wgsl) | All paths | Low | General | Built: `toneMapping: 'aces'`. The scene's art picks one curve |
| AgX curve | Bright colors fade to white and mostly keep their hue | Blender, Godot and three.js, named in [Gran Turismo 7's talk](https://blog.selfshadow.com/publications/s2025-shading-course/pdi/s2025_pbs_pdi_slides.pdf) | Yes: `agx`, and `agx-punchy` by default | All paths | Low | General | Built: `toneMapping: 'agx-punchy'`, the default, or `'agx'` |
| Khronos PBR Neutral | Keeps a product's own color | [Khronos](https://github.com/KhronosGroup/ToneMapping), [model-viewer](https://modelviewer.dev/examples/tone-mapping) | Yes: `neutral` | All paths | Low | Shops | Built: `toneMapping: 'neutral'`, for products, not landscapes |
| A curve with a straight middle | Midtones stay as lit, and only the ends bend | [The Callisto Protocol](https://advances.realtimerendering.com/s2023/SIGGRAPH2023-Advances-The-Rendering-of-The-Callisto-Protocol-JimenezPetersen_SlidesOnly.pdf), which says that it "helps to portray photorealism" | Partly: a custom curve can do it | All paths | Low | Crisp daylight | Not in the engine as a named curve. A custom curve can do it |
| Two mappings blended | Sunsets keep their hue, with a slight film shift | [Gran Turismo 7](https://blog.selfshadow.com/publications/s2025-shading-course/pdi/s2025_pbs_pdi_slides.pdf) | None found | All paths | Low | Sunset | Not in the engine as a named curve. A custom curve can do it |
| Tony McMapface | A plain, neutral curve | [Its author's table](https://github.com/h3r2tic/tony-mc-mapface); no game confirmed | Partly: as a custom curve | All paths | Low | General | Replaced by AgX, which fills this role. A custom curve can hold its table |
| Local exposure | Sky color and shaded detail in one picture | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf); [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/auto-exposure-in-unreal-engine) | Yes: `localExposure`, off by default ([D-511](decisions/D-511-local-exposure.md)) | WebGPU and WebGL2. [Wronski](https://bartwronski.com/2022/02/28/exposure-fusion-local-tonemapping-for-real-time-rendering/) has a WebGL demo | [About 0.25 ms on a PS4 at 1080p](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | Very high: a bright sky over shade | Built: `post.set({ localExposure: { shadows, highlights } })`, with `shadows: 1` at night |
| Automatic exposure | The view adapts from sun to shade | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/auto-exposure-in-unreal-engine) | Yes: a histogram on WebGPU and a 16 x 16 average on WebGL2, in [exposure.rs](../crates/null3d-render/src/exposure.rs) | All paths | Low | Routes between sun and shade | Built: `post.set({ autoExposure: { minEv, maxEv } })`. Narrow limits stop the picture from pumping |
| Exposure compensation curve and metering mask | Night stays dark, and the sky does not set the exposure | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/auto-exposure-in-unreal-engine) | Partly: center weights and limits | All paths | Low | Night | Partly: center weights, limits, and one offset in `compensation`. There is no curve and no mask |
| Metering from light, not surface color | Dark ground does not brighten the picture | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | None found: it meters the picture | WebGPU; coarse on WebGL2 | Low | Pale gravel beside dark moss | Not in the engine. Narrow `minEv` and `maxEv` limit the error |
| White balance and grading | One mood, with neutral whites where wanted | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/color-grading-and-the-filmic-tonemapper-in-unreal-engine) | Yes: [D-214](decisions/D-214-grading-controls.md) and `.cube` tables | All paths | Low | High: one mild grade gives a mood | Built: `post.set({ grading })` and `lut`. Make one mild grade for each time of day |
| Night vision shift | Moonlit scenes turn blue and lose color | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) | Partly: a helper of the examples, [night-eye.ts](../examples/lib/night-eye.ts) | All paths | Low | Moonlit scenes | Practice: a `lut` that takes color and red from dim pixels and leaves bright ones, with `lutIntensity` rising as the sky's light goes |
| Display P3 | Deeper reds, oranges and blues | Common on phones and laptops | No: [Gaps](gaps.md) | WebGPU, and [WebGL2](https://github.com/mdn/browser-compat-data) in Chrome 104, Firefox 132 and Safari 16.4 | Low | Red leaves, flowers and sea | Not in the engine. The canvas is 8-bit sRGB |
| HDR output | Glints and lamps go brighter than white | [Gran Turismo 7](https://blog.selfshadow.com/publications/s2025-shading-course/pdi/s2025_pbs_pdi_slides.pdf) | Yes: `hdrDisplay` | WebGPU only | Low: a gain in the final pass, and a canvas of twice the bytes | Water and lamps | [D-573](decisions/D-573-light-brighter-than-white.md) |

[Unreal's guide](https://dev.epicgames.com/documentation/en-us/unreal-engine/color-grading-and-the-filmic-tonemapper-in-unreal-engine) warns that a grading table made for a normal screen does not suit an HDR screen. null3D's table follows the tone curve, so that a custom curve still works ([D-214](decisions/D-214-grading-controls.md)). The HDR output grades a bright color at its brightest shade up to white, and gives it its brightness back after ([D-573](decisions/D-573-light-brighter-than-white.md)).

Ghost of Tsushima mixes 40% of an edge-keeping blur with 60% of a wide soft blur, to avoid rings and halos. God of War's earlier method, a plain blurred brightness, [had halos](https://bartwronski.com/2022/02/28/exposure-fusion-local-tonemapping-for-real-time-rendering/).

## Lens and film effects

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Mip-chain bloom | Very bright things glow | [Call of Duty: Advanced Warfare](https://www.iryoku.com/next-generation-post-processing-in-call-of-duty-advanced-warfare/) | Yes: [bloom.rs](../crates/null3d-render/src/bloom.rs) | All paths | Low | Glints, lamps and fire | Built: `post.set({ bloom: { intensity, threshold } })`. A glowing white wall means too much |
| Convolution bloom | A true lens star | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/bloom-in-unreal-engine), for cinematics | No | WebGPU | High | Hero stills | Replaced by mip-chain bloom, with the lens kit's streak for the star |
| Lens flare and ghosts | The sun is in the lens | [Unity HDRP](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/shared/lens-flare/Override-Screen-Space-Lens-Flare.html) | Partly: a streak in the [lens kit](../docs/guides/lens-kit.md) | All paths | Low | Short sun shots | Partly: the lens kit has the streak. Ghosts and flares are not in the engine |
| Lens dirt | Smudges light up near the sun | three.js has a [display node](https://github.com/mrdoob/three.js/tree/dev/examples/jsm/tsl/display) | None found | All paths | Low | Weak | Not in the engine. A custom effect can draw it. The scene's art decides where it belongs: a dirty lens is part of the story, or it is absent |
| Vignette | Darker corners hold the eye | Common | Yes: [grading.rs](../crates/null3d-render/src/grading.rs) | All paths | Low | Every scene | Built: `post.set({ vignette: { intensity } })`. Reduce it once a viewer sees it |
| Film grain | Breaks up flat areas | Common | Yes: [lens kit](../docs/guides/lens-kit.md) | All paths | Low | Moody scenes | Built: copy the [lens kit](../docs/guides/lens-kit.md) |
| Chromatic aberration | Color fringes at the edges | Common | Yes: [lens kit](../docs/guides/lens-kit.md) | All paths | Low | Damage and speed | Built: copy the [lens kit](../docs/guides/lens-kit.md). The scene's art decides where it belongs, such as damage and speed. It came second-worst in [PC Gamer's reader vote](https://www.pcgamer.com/hardware/motion-blur-is-the-worst-effect-in-games-confirmed/) |
| Depth of field | One subject stands out | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/cinematic-depth-of-field-in-unreal-engine) | Yes: [dof.rs](../crates/null3d-render/src/dof.rs) | All paths, off on Low | Medium | Close shots | Built: `post.set({ dof: { aperture, focusDistance } })`. Strong blur makes a large place look like a toy |
| Motion blur | Fast motion looks smooth | [Call of Duty: Advanced Warfare](https://www.iryoku.com/next-generation-post-processing-in-call-of-duty-advanced-warfare/) | Yes: [motion_blur.rs](../crates/null3d-render/src/motion_blur.rs) ([D-502](decisions/D-502-motion-blur.md)) | All paths | Medium | Fast camera and fast objects | Built: `post.set({ motionBlur: { shutter } })`, for fast scenes, with a switch for the player. It was voted the worst effect in [the same vote](https://www.pcgamer.com/hardware/motion-blur-is-the-worst-effect-in-games-confirmed/) |

## Clean edges, upscaling and noise

"Edge smoothing" is five separate jobs: outlines, shiny sparkle, leaf cut-outs, shimmer in motion, and upscaling. Each has its own cure.

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| MSAA | Smooth outlines with no blur | Common | Yes: 4 samples on Ultra | All paths | Ultra | Buildings, branches | Built: 4 samples on Ultra, or where a page asks. It multiplies the cost of light, and does not stop shiny sparkle |
| SMAA | Better edges than FXAA from one frame | three.js has a [display node](https://github.com/mrdoob/three.js/tree/dev/examples/jsm/tsl/display) | No | All paths | Low | Small | Replaced by FXAA, and by MSAA on Ultra |
| Specular smoothing | No sparkle on fine bumps | [Square Enix research](https://www.jp.square-enix.com/tech/library/pdf/ImprovedGeometricSpecularAA.pdf) | Yes: a filter and a roughness bake ([Lighting](../docs/concepts/lighting.md)) | All paths | Low | Wet stone, tiles | Built: the filter needs no setting, and `bunx @null3d/cli assets optimize` bakes the roughness |
| Leaf cover kept in small mips | Far trees stay full | [The Witness](https://www.ludicon.com/castano/blog/articles/computing-alpha-mipmaps/) | None found: [mipmap.wgsl](../crates/null3d-shaders/wgsl/mipmap.wgsl) takes a plain average | All paths | None at run time | High for plants | Partly: impostors keep their cover, and `alphaToCoverage` smooths the edges. Mip levels take a plain average |
| Temporal anti-aliasing | Leaves and highlights stay calm | [Unreal](https://de45xmedrsdbp.cloudfront.net/Resources/files/TemporalAA_small-59732822.pdf); ["near-universal in AAA titles"](https://advances.realtimerendering.com/s2026/content/siggraph2026_advances_dcraig_v1_0_publish.pdf) | Opt-in ([D-408](decisions/D-408-opt-in-temporal-resolve.md)); no preset uses it ([D-206](decisions/D-206-temporal-resolve.md)) | All paths | 1.4 to 2.0 ms on WebGPU (D-206) | Mixed: calmer grass, but softer and smeared | Built: `post.set({ taa: true })`. No preset turns it on, because the resolve softens and smears the picture |
| Temporal upscaling | Near-full detail from fewer pixels | [FSR](https://gpuopen.com/manuals/fidelityfx_sdk/techniques/super-resolution-temporal/); [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/temporal-super-resolution-in-unreal-engine) | No: [D-206](decisions/D-206-temporal-resolve.md) rejects the resolve | WebGPU: [three.js has one](https://github.com/mrdoob/three.js/blob/dev/examples/jsm/tsl/display/TAAUNode.js) | [0.7 ms on an RX 7900 XTX, 5.4 ms on an RX 590](https://gpuopen.com/manuals/fidelityfx_sdk/techniques/super-resolution-temporal/), at 4K Quality | High if it stays sharp | Not in the engine. The spatial upscaler does the job |
| DLSS and XeSS | Learned upscaling | [XeSS](https://github.com/intel/xess) needs Shader Model 6.4 | No | The vendor libraries do not load in a page. Small networks run in WebGPU compute ([WebSR](https://github.com/sb2702/websr)) | No figure for null3D | High if it stays sharp | Native only for the [vendor libraries](aaa-rendering.md#what-a-native-build-can-add). A small network in compute is not in the engine, and the spatial upscaler does this job |
| Frame generation | Invented frames between real ones | [FSR 3](https://gpuopen.com/manuals/fidelityfx_sdk/techniques/super-resolution-interpolation/), with its own swapchain | No | A page does not control the swapchain. A shader can draw an in-between picture from motion vectors (judgment) | None | None | Native only for the form that [owns the display's frames](aaa-rendering.md#what-a-native-build-can-add). A form in shaders is not in the engine, and it adds delay |
| Sharpening | Crisp detail after smoothing | FSR's RCAS | Yes: [D-205](decisions/D-205-sharpening.md) | All paths | Low | Every scene | Built: `post.set({ sharpen })`. Bright outlines mean too much |
| Dither | No bands in sky and fog | [INSIDE](https://loopit.dk/banding_in_games.pdf) | Yes: last in the frame | All paths | Low | Skies and fog | Built: it needs no setting |
| Spatiotemporal blue noise | Harsh noise becomes fine noise | [NVIDIA](https://research.nvidia.com/publication/2022-07_spatiotemporal-blue-noise-masks) | Partly: gradient noise in [ao.wgsl](../crates/null3d-shaders/wgsl/ao.wgsl) and [dof.wgsl](../crates/null3d-shaders/wgsl/dof.wgsl) | All paths | Low | Fog, soft shadows | Partly: gradient noise in the occlusion and depth of field shaders |

Two open temporal upscalers target phones: [Snapdragon GSR 2](https://github.com/SnapdragonStudios/snapdragon-gsr) and [Arm ASR](https://github.com/arm/accuracy-super-resolution). They are the first ones to test for the temporal upscaling row. The [survey of temporal methods](http://behindthepixels.io/assets/files/TemporalAA.pdf) names blur and ghosts as problems that no method fully solves, which agrees with D-206's figures.

## Performance methods

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Even frame pacing | Motion looks smooth, not only fast | [An NVIDIA study](https://research.nvidia.com/publication/2024-08_variable-frame-timing-affects-perception-smoothness-first-person-gaming): 12 ms of variation is visible, and 4 ms has little effect | Partly: objects moved by fixed steps are not blended between steps ([Time](../docs/api/time.md)) | All paths | Low | Every camera move | Partly: fixed steps have no blend between them, so raise `fixedRate`. A [native build](aaa-rendering.md#what-a-native-build-can-add) can take the clock of the display |
| Dynamic resolution | Holds the rate in heavy views | Common | Yes: [governor.ts](../packages/engine/src/quality/governor.ts), on for phones | All paths | Low | Phones | Built: it needs no setting on phones |
| Early pipeline builds | No freeze at first sight | [Unreal](https://dev.epicgames.com/documentation/en-us/unreal-engine/pso-precaching-for-unreal-engine) | Yes: [D-56](decisions/D-56-first-use-shader-files.md) and asynchronous builds | All paths; weaker on some Android WebGL2 | Low | Every first visit | Built: it needs no setting. Walk the full route from a cold cache |
| One scene for every device | The mood survives on a phone | [HypeHype](https://advances.realtimerendering.com/s2025/content/s2025_stb_lighting_v1.1_notes.pdf) runs on $99 phones and plans for bandwidth and heat | Yes: the quality presets | All paths | Low | General | Built: the quality presets. Light, exposure and grade stay equal on every preset |
| Tile memory | None; it saves phone bandwidth | [WebGPU](https://github.com/gpuweb/gpuweb/blob/main/proposals/transient-attachments.md) | Yes: transient attachments | Chrome 146 | Saves time | Phones | Built: it needs no setting |
| Variable-rate shading | Dull areas shade coarsely | [Gears Tactics](https://devblogs.microsoft.com/directx/gears-tactics-vrs/): up to 18.9% faster, with faults on cut-outs | No | No WebGPU proposal found | None | Poor for leaves | Native only: [Metal and Vulkan have it](aaa-rendering.md#what-a-native-build-can-add). Effects at half size are a different technique, and the engine has them |
| Checkerboard rendering | Half the pixels each frame | Described in [the survey](http://behindthepixels.io/assets/files/TemporalAA.pdf) | No | Possible | Medium | None | Replaced by the spatial upscaler and dynamic resolution |
| Async compute | None; it fills idle GPU time | [Doom: The Dark Ages](https://advances.realtimerendering.com/s2025/content/SOUSA_SIGGRAPH_2025_Final.pdf): about 0.5 ms on consoles | No | WebGPU has one queue | None | None | Native only: [a second queue](aaa-rendering.md#what-a-native-build-can-add) |

## Camera work

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Lens for each view | Wide shows space; long brings the backdrop near | Common | Yes: `setFocalLength` ([Cameras](../docs/api/cameras.md)) | All paths | None | Every scene with composed views | Built: `camera.setFocalLength(mm)`. Choose a lens for each named view |
| Composed views | Each stop reads as a picture | [A Rockstar North talk](https://80.lv/articles/the-gdc-talk-about-visual-development-in-games): layers near, middle and far, and no edges that only touch | No guidance found | All paths | None | Very high | Practice: 5 to 8 named views for each scene |
| Handheld motion | A person seems to hold the camera | Common | No. The examples' shared camera does not sway ([D-170](decisions/D-170-showcase-camera.md)) | All paths | None | Short scenic shots and slow tours | Practice: turn the view by slow waves, under a tenth of a degree and less with a long lens. Leaves and thin lines flicker more, so compare it with the plain route, and stop it with `preferences.reducedMotion` |
| Comfort switches | No motion sickness | [Xbox guideline 117](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/117): shake, bob and motion blur can be turned off | Partly: [Accessibility](../docs/guides/accessibility.md) | All paths | None | General | Built: `preferences.reducedMotion`. A scene needs switches with any shake or motion blur |

## Art direction and look development

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Light before color | The picture reads in gray | [The Last of Us](https://sites.google.com/a/c.ringling.edu/ringling-ca-ga-wiki/gdc-notes/noa-belfer-gdc-visit), from an attendee's notes | No guidance found | All paths | None | Every scene | Practice: review each view in gray |
| Key, fill and rim light | Shape, and a subject that stands off its background | [Robert Yang's talk](https://www.blog.radiator.debacle.us/2018/03/gdc-2018-how-to-light-level-slides-and.html): it works where the camera is known | No guidance found | All paths | Low | A statue, a tower or a person | Practice: turn the sun to suit the main views |
| Focal point | The eye knows where to go | [Team Fortress 2](https://cdn.fastly.steamstatic.com/apps/valve/2008/GDC2008_StylizationWithAPurpose_TF2.pdf): most contrast at the focus, clear outlines, cool shadows | No guidance found | All paths | None | Every scene | Practice: put the most contrast on the subject |
| Color plan for each time | Mood changes on purpose | [Ghost of Tsushima](https://blog.playstation.com/2020/10/26/from-brush-to-blade-the-concept-art-process-behind-ghost-of-tsushima/): bold color and stark themes | No guidance found | All paths | None | A day that passes | Practice: 3 to 5 colors for each time |
| Sky and land that agree | Things sit in their place | [Far Cry 3](https://blog.selfshadow.com/publications/s2012-shading-course/mcauley/s2012_pbs_farcry3_slides_v2.pdf) | Yes, where one sky drives light, fog and reflections | All paths | None | Every outdoor scene | Practice: one sky drives the light, the fog and the reflections |
| Scale cues | A large place feels large | Common | No guidance found | All paths | Low | Large places | Practice: doors, steps, birds and haze |
| Lights with a reason | The place has a past | [Assassin's Creed Valhalla](https://80.lv/articles/looking-at-the-lighting-workflow-in-assassin-s-creed-valhalla) | No guidance found | All paths | None | Towns at night | Practice: each lamp has a cause in the story |
| Quiet areas | Clear shapes, less noise | [The Witness](https://www.artofluis.com/wp-content/uploads/2014/03/gdc2014_luisantonio_theartofthewitness.pdf) | No guidance found | All paths | None | Busy ground | Practice: leave places where the eye can rest |
| Even texel density and wear | No object looks borrowed | Common | None found | All paths | None | Assets from several sources | Not in the engine. No tool reports texels per meter |
| Measured surface colors | Things take light correctly | [Far Cry 3](https://blog.selfshadow.com/publications/s2012-shading-course/mcauley/s2012_pbs_farcry3_slides_v2.pdf): a color chart in the photo. [Unreal's values](https://dev.epicgames.com/documentation/en-us/unreal-engine/physically-based-materials-in-unreal-engine): soil 0.13, grass 0.21, concrete 0.51 | None found | All paths | None | High | Not in the engine. No tool warns about a color outside the range, so compare each one with a published value |
| Look-development scene | Separates a bad material from bad light | [Ghost of Tsushima](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) made a diffuse color chart. Gray and chrome balls are common | None found | All paths | None | High | Not in the engine. Put a gray ball and a chrome ball in the scene |
| Exposure views | Shows clipped and crushed areas | [The Callisto Protocol](https://advances.realtimerendering.com/s2023/SIGGRAPH2023-Advances-The-Rendering-of-The-Callisto-Protocol-JimenezPetersen_SlidesOnly.pdf): a zone exposure system | None found in the [debug views](../docs/api/debug.md) | All paths | None in play | High | Not in the engine. Read the picture in gray in an image editor |
| Photo match | Trains the eye on small faults | [The Callisto Protocol](https://advances.realtimerendering.com/s2023/SIGGRAPH2023-Advances-The-Rendering-of-The-Callisto-Protocol-JimenezPetersen_SlidesOnly.pdf): real scenes rebuilt and compared side by side | No process found | All paths | Time | Very high | Practice: put each named view beside a photograph |
| Path-traced reference | Shows which light is missing | [Frostbite](https://seblagarde.wordpress.com/wp-content/uploads/2015/07/course_notes_moving_frostbite_to_pbr_v32.pdf), which trusts the real world most | Partly: `lighting-report` in the command line tool | Offline | Time | Bounce light | Partly: `lighting-report` in the command line tool names lighting faults. No tool draws a path-traced picture |

## Review and presentation

| Technique | What it does for the eye | Who uses it | In null3D | In a browser | Cost | Value | State |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Visual target, then one finished area | Everyone aims at one picture | [Meta's art guide](https://developers.meta.com/horizon/design/art-preproduction/) | No guidance found | Not relevant | Time | High | Practice: agree on the picture before building |
| Fresh-eyes review | Finds faults that the author stops seeing | Common | Yes: [the look bar](image-tests.md#the-look-bar) | Not relevant | Low | High | Practice: use the [checklist](#screenshot-checklist) |
| FLIP comparison | Measures difference as people see it | [NVIDIA](https://research.nvidia.com/publication/2020-07_FLIP) | None found: [compare.js](../packages/cli/src/compare.js) counts changed pixels | Offline | Low | General | Not in the engine. `bunx @null3d/cli test` counts changed pixels. FLIP measures difference, not beauty |
| Quiet interface | Panels do not fight the picture | Common | Not checked | All paths | None | Every scene with an interface | Practice: judge the picture with the interface hidden, then shown |
| Good sound | People can rate the same picture differently | [A thesis on video and audio quality](https://www.diva-portal.org/smash/get/diva2:878700/FULLTEXT01.pdf) | Not checked | All paths | Low | Water, wind and sea | Practice: give water, wind and sea their sound |

## What separates AAA from merely correct

The effects make a picture correct. These habits do the rest:

1. A target exists first. The team picks reference pictures before it builds ([Valhalla](https://80.lv/articles/looking-at-the-lighting-workflow-in-assassin-s-creed-valhalla)).
2. The picture sits beside photographs, and people look for small differences ([Callisto](https://advances.realtimerendering.com/s2023/SIGGRAPH2023-Advances-The-Rendering-of-The-Callisto-Protocol-JimenezPetersen_SlidesOnly.pdf)).
3. Surface colors are calibrated. Wrong ones mean that characters "don't sit in the scene" ([Far Cry 3](https://blog.selfshadow.com/publications/s2012-shading-course/mcauley/s2012_pbs_farcry3_slides_v2.pdf)).
4. Light has a plan, with the most contrast at the subject ([Team Fortress 2](https://cdn.fastly.steamstatic.com/apps/valve/2008/GDC2008_StylizationWithAPurpose_TF2.pdf)).
5. Views have near, middle and far layers ([Rockstar North](https://80.lv/articles/the-gdc-talk-about-visual-development-in-games)).
6. Quality is even. Callisto calls light leaks the "most dangerous enemies of photorealism".
7. Physics is the start. Ghost of Tsushima lets artists [depart from it](https://advances.realtimerendering.com/s2021/jpatry_advances2021.pdf) when they light a scene.
8. [Everything moves](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/), in one shared wind.
9. Some areas stay quiet ([The Witness](https://www.artofluis.com/wp-content/uploads/2014/03/gdc2014_luisantonio_theartofthewitness.pdf)).
10. It holds in motion. Shimmer, pops and uneven frames spoil a good still.

## Screenshot checklist

Answer yes or no. Each "no" names a fault. Questions 1 to 17 need one picture. Questions 18 to 20 need a photo, a clip or a second picture.

1. Can you name the subject within two seconds?
2. Is the strongest contrast on or beside the subject?
3. In gray, do near, middle and far separate clearly?
4. Are the main outlines clear, with nothing important cut off and no edges that only just touch?
5. Can you tell where the main light comes from, and do all shadows agree?
6. Do shaded areas show detail and some color, not flat black or gray?
7. Do the sky and bright areas keep color and shape, not plain white?
8. Do sky, haze, light and reflections belong to the same time and weather?
9. Does every object meet the ground with a contact shadow and a believable join?
10. Can you tell stone, wood, metal, leaf and water apart by how they reflect light?
11. Do known materials have believable brightness beside each other?
12. Is detail equally fine on neighboring objects at the same distance?
13. Are repeats hidden, with no visible tiling, cloned plants or equal spacing?
14. Do surfaces show wear, dirt or damp where use and weather would put them?
15. Can you tell the true size from a familiar object?
16. Is there a quiet area where the eye can rest?
17. Do lens effects go unnoticed until you look for them?
18. Beside a photo of a similar place, does the picture hold up in light, color and detail?
19. In motion, are leaves, water and shiny edges calm, with no ghosts, pops or stutter?
20. On the Low preset, are the subject, the light and the mood the same?

A reviewer, human or agent, writes the evidence and its place in the picture beside each answer. The answer is "cannot tell" when the picture does not show it. An author never reviews their own pictures.

## How sure the facts are

- Costs from consoles and desktop cards do not predict browser costs. Local exposure has no measured GPU time in null3D yet.
- Apple's notes and MDN disagree on HDR in Safari. The [Safari 26 notes](https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes) list HDR in a WebGPU canvas. [MDN's data](https://github.com/mdn/browser-compat-data/blob/main/api/GPUCanvasContext.json) lists `toneMapping` as unsupported there. A test on an HDR screen settles it.
- The Rockstar North and The Last of Us points come from a report and an attendee's notes, not from the talks.
- No studio source was found for gray and chrome balls, texel density or scale cues. They are marked "Common".
- PC Gamer's voters chose to take part, so the vote does not speak for all players.
- The limits on async compute and on the swapchain rest on general knowledge of WebGPU, with no source.
