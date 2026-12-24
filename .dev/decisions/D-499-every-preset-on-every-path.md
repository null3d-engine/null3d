# D-499: Every preset on every GPU path

Status: decided by the owner and built. Pending: the benchmark pages' GPU times at High on WebGL2 on a Mac.

Summary: WebGPU, its compatibility mode and WebGL2 all run Low, Medium, High and Ultra, and a menu offers all four on every device. Where a path lacks a feature of a heavier preset, that preset draws the closest look the path has: compatibility mode draws High's bounce light and skin blur on HDR color with FXAA wherever that light will draw, and WebGL2 keeps shadow maps within the device's texture limit. A first run's calibration climbs to High on every path, and each path keeps its own stored result.

## Question

WebGL2 and compatibility mode ran Medium at most. A page, a switch or a player that asked for High or Ultra there got Medium's settings under High's name, and the demos' menus showed High and Ultra as unavailable. A Galaxy S24+ in Brave, which offers WebGL2 alone, could not pick High at all. Can every path run every preset, and what does each heavier value draw where the path lacks its feature?

## Rule

The owner ruled that every preset is selectable at all times on every GPU path, and that High and Ultra must really run there. Each value that a path cannot draw as WebGPU does takes the closest look that the path has, never Medium's value under another name ([hard rule 40](../../AGENTS.md#hard-rules)). A first run's calibration climbs to High on every path, never to Ultra, and the memory rule that holds a device with little memory lower stays.

Redrawing the references found that S5 drew differently in each thread mode on a Mac without multisampling. The owner ruled that the engine's determinism is proved on what it hands the GPU, byte for byte, in every thread mode, on every path and GPU. Pictures stay exact, except where the GPU groups pixels freely: an Apple GPU drawing without multisampling may differ within a bound set from the measured states. The engine takes no per-triangle slopes to remove that freedom.

## Data

Each setting of the preset table was read against the frame graph, the device limits and the shader paths of compatibility mode and WebGL2. The values below are the ones whose High or Ultra setting meets a limit there; every other setting draws the same on each path.

| Setting | High and Ultra on WebGPU | Compatibility mode | WebGL2 |
| --- | --- | --- | --- |
| Bounce light (`bounceRays`) and skin blur (`subsurfaceSamples`) | 4 and 8 rays; 17 and 25 taps | Both need HDR color, and compatibility mode cannot multisample it on a phone (see below), so its MSAA draws the 8-bit path. Once High's or Ultra's light will draw, the engine moves to HDR color with FXAA, and both draw. | HDR color with MSAA where the device multisamples 16-bit floats, else the move that compatibility mode makes. |
| Anti-aliasing (`antialias`) | MSAA 4x | After the move the frames draw FXAA, which `engine.quality.antialias` reports; the setting keeps MSAA. | MSAA 4x, or FXAA after the move on a device without multisampled 16-bit floats. |
| Exposure meter (`exposureMeter`) | Histogram | Histogram | 16 x 16 cells: WebGL2 has no compute shaders. |
| GPU occlusion culling (`gpuOcclusion`) | On | On | Off: no compute shaders. Every object draws, and the picture is the same. |
| Shadow map and hero tile (`shadowMapSize`, `heroTileSize`) | 2,048 on High, 4,096 on Ultra | 4,096 fits compatibility mode's texture limit. | The largest power of two within the device's texture limit, at least 2,048. |

Compatibility mode's lower limits hold every build that a heavier preset makes there. Its largest texture, 4,096, takes Ultra's largest shadow map. Every shader build that the mode can make reads no storage buffer or storage texture in the vertex stage, and at most 4 of each in the fragment stage. High's GPU occlusion culling and exposure histogram run there too; the culling's workgroups hold 128 invocations, the mode's limit, and the others fewer. The pipeline tests (`gpu/webgpu/pipelines.test.ts`) check each build's storage per stage and each compute workgroup against those limits.

Ambient occlusion, contact shadows and the effects that need HDR color need float render targets on WebGL2. A device without them draws none of these at any preset, so the preset does not change them.

The move to FXAA follows the light that will really draw, as the core decides it. The bounce light draws while the scene sets no light probe grid, and the skin blur while a live material has a scatter radius. A scene with a probe grid and no scattering material therefore keeps MSAA at High and Ultra, since FXAA would lose edge quality and gain no light there. The move comes in the first frames, or later in play when a scattering material arrives, and the engine keeps HDR color for its life, as after bloom.

Low and Medium make no move for this light. WebGL2's Medium has 4 bounce rays, which draw only where the device's color is HDR already, as before this change: a WebGL2 device without multisampled 16-bit floats keeps MSAA at Medium. A page or a sketch that gives `bounceRays` or `subsurfaceSamples` itself moves the engine at any preset, once the light will draw.

Every stored calibration result starts over once, because the stored name now holds the GPU path for WebGPU too. Each device then calibrates again on its next first run.

How the data was produced: the quality tests (`tests/image/quality.spec.ts`) on a MacBook Pro's GPU in the pinned Chrome for Testing, through the machine's job queue, at the branch's head. All 68 tests passed. High and Ultra on WebGL2 and in compatibility mode report the preset's own settings, apart from GPU occlusion culling on WebGL2. Compatibility mode's frames draw FXAA at High and Ultra in the test scene, which has no light probe grid. A first run's calibration climbed from Low to High on WebGPU, in compatibility mode and on WebGL2, holding 60 frames a second at each preset on the light test scene.

Phones on BrowserStack Automate ran Creek, the heaviest showcase, at each fixed preset. Each page reported the preset and path it was asked for, drew, and lost neither the GPU nor the tab. The cloud displays ran at 30 Hz, so no row can pass one 33.3 ms period.

| Device | Path | High: median ms, fps, memory | Ultra: median ms, fps, memory |
| --- | --- | --- | --- |
| Galaxy S25 (Adreno 830) | Compatibility mode | 33.3, 21.9 fps, 444 MB | 100.0, 10.7 fps, 698 MB |
| Galaxy S25 | WebGL2 | 66.7, 15.2 fps, 528 MB | 199.9, 5.4 fps, 932 MB |
| Galaxy S24 (Xclipse 940, WebGL2 alone) | WebGL2 | 66.7, 16.2 fps, 529 MB | 100.1, 8.9 fps, 919 MB |

The S24's Medium row read 66.7 ms and 479 MB, so High there costs memory and no display period. The runs are in the device records ([S25](../tested-devices/galaxy-s25-sm-s931b-chrome/20261222-234932-vegetation.md), [S24](../tested-devices/galaxy-s24-sm-s921b-chrome/20261222-231252-vegetation.md)).

A weak tablet, the Galaxy Tab A9 Plus (Adreno 619, 4 GB), ran Ultra on WebGL2 without losing the tab. Skyway drew 0.9 frames a second. Island drew its first frame at 148 s and then less than one frame in 5 seconds, with no lost GPU and no crash ([Skyway](../tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/20261222-233002-demos.md), [Island](../tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/20261222-234608-demos.md)). The tablet cannot run Creek at any preset, a limit that its earlier runs at Low found too and that Medium shares unchanged ([record](../tested-devices/galaxy-tab-a9-plus-sm-x216b-chrome/20261222-231252-vegetation.md)). A player who picks Ultra on such a device gets a slow picture, not a lost tab, and the first run's calibration never climbs above High.

### Why compatibility mode trades MSAA for FXAA

Compatibility mode cannot multisample 16-bit float color: item 22 of WebGPU's compatibility mode proposal forbids it, and Chrome refuses such a texture with "does not support multisampling". The packed small float format, which the engine takes for HDR color where the device draws into it, may be multisampled in the mode where its feature `rg11b10ufloat-renderable` is offered. A 4x multisampled target of it with a resolve drew in compatibility mode on an M3 Max, on Metal.

Phones that run the mode on OpenGL ES do not offer that feature. BrowserStack's Moto G71 5G (Adreno 619) and Galaxy M32 (Mali-G57), both on Android 11 with Chrome 152, gave adapters without the core features, and neither listed `rg11b10ufloat-renderable`. Their HDR color is therefore 16-bit floats, which the mode cannot multisample: there, MSAA and HDR color exclude each other, and FXAA is the only anti-aliasing that HDR light can draw with. The engine's rule follows the phones. The devices that offer the packed format in the mode, a Mac with an Apple GPU on Metal and the Galaxy Tab A9 Plus on Vulkan, run core WebGPU for a visitor, and reach compatibility mode only under the `?gpu=compat` switch. On the Tab A9 Plus forced into the mode, High drew about 1 frame a second with MSAA and with FXAA alike (750 to 1,700 ms of GPU time a frame, on a display at 45 Hz), so its figures decide nothing.

### What the redrawn references prove

Every reference that this change redrew on WebGL2 and in compatibility mode on a Mac with an Apple GPU, 474 of them, drew at High, or at Ultra for the hero shadow demo. One run of those tests with Medium put back as the cap of both paths, as main had it, matched main's references exactly in 469 of them: their change is the preset alone. The other five changed for named reasons. The small S5 crowd is a new test, on each of the two paths. The three bounce light tests in compatibility mode (`bounce-bounce`, `bounce-gloss-bounce` and `demo-bounce-light`) ask for bounce light themselves. On main, compatibility mode with MSAA kept the 8-bit path and drew none of it, so main's `bounce-bounce` picture was the same as `bounce-off`. Rule 2 below moves the engine to HDR color once that light will draw, and the light now shows.

### References that passed under their limits

That redraw left alone every reference whose test still passed under its limit. A byte-for-byte check of every WebGL2 and compatibility mode test on a Mac with an Apple GPU, at the branch's head, then found 634 pictures that differ from their references. 209 of them compare with another test's reference or with WebGPU's, so they stay under their limits. The other 425 (299 on WebGL2 and 126 in compatibility mode) were drawn again from that run, and each of the 20 that moved most was traced to its cause:

- High's light alone. Drawn at Medium at the same head, `background-environment`, `translucency-maps`, `translucency-volume`, `lod-shadows` and `shadows-contact` in compatibility mode match their old references, at most 19 pixels off by 2 levels.
- Main's drift, with High's light on top. At Medium, `background-cubemap`, `background-cubemap-ortho`, `fog-sun`, `fog-exponential`, `texture-background` and `background-sky-flat` in compatibility mode differ from their references by 1 level on 50,000 to 130,000 pixels, and High adds changes of more than 2 levels.
- Main's drift alone. At Medium, main's head (bbc067294) and this branch draw `sky-layer-scene-pass`, `water-fall`, `fog-sun`, `background-cubemap` and `demo-hero-shadow-tile-1024` in compatibility mode, and `fog-exp2`, `fog-linear`, `lines-basic`, `lines`, `lut-vignette-scale-50` and `texture-background` on WebGL2, byte for byte the same. The references date from October and November. WebGL2 draws bounce light at Medium too, so those six WebGL2 pictures are the same at High.

Twelve compatibility mode references from the High redraw differ again: `creek-render-scale-opening`, `creek-water-close`, `demo-hero-shadow-tile-1024`, `demo-vegetation-wind`, `gltf-dispersion`, `gltf-iridescence-dielectric`, `gltf-iridescence-metallic`, `gltf-toy-car`, `room-fxaa`, `s5`, `s6` and `vegetation-grass-shadow`. The `room-fxaa` test now turns the bounce light off. The others came from an engine core that did not match the commit they were drawn at: that run followed a rebuild of the branch's history, and the core was not built again in between. A clean build of that same commit draws the new pictures byte for byte, on the hero tile, S5 and both iridescence tests, and so does the reflection change after it. Three drawings at the head match each other. Under the old core the hero tile drew 1 to 2 levels bluer on 172,368 pixels.

On WebGPU, main's head draws `morph`, `morph-closeup` and `custom-texture-array` byte for byte as this branch does, and all three differ from references of October and November. The `morph` and `morph-closeup` references were drawn again, because the WebGL2 and compatibility mode morph tests compare with them. The `custom-texture-array` test keeps its reference.

### Reflections at a quarter beside a half grid

Every screen effect draws on one screen grid, at the largest scale that any of them asks for. At High, ambient occlusion, contact shadows and bounce light run at half, so the reflections' trace ran at half too, even at a quarter reflection scale. The governor's reflection step then saved nothing. The trace now keeps its own corner of the grid at its own scale. The quarter test then draws 2 x 2 blocks in the reflected ball and panel on every path: 1,029 to 1,050 pixels move by more than 25 levels from the half test, where they moved none before.

A cloud Galaxy S25 (Adreno 830) timed it on core WebGPU, on S1's polished floor at High with the governor off. Three rounds at each scale ran alternately, and each round reports the median GPU time of the whole frame. A quarter took 24.77, 24.77 and 24.84 ms (mean 24.79). Half took 25.53, 25.40 and 25.30 ms (mean 25.41). The quarter saves 0.62 ms a frame, 2.4 per cent, and no round of one scale overlaps a round of the other. The display ran at 30 Hz, so frames a second say nothing here. Each reflection pass alone takes less than the timer's step of about 0.07 ms, so only the whole frame shows the saving. A run on a Mac with an Apple GPU was void: other programs took most of the GPU's time.

### Thread modes on Apple's GPU

Every figure below is S5's held frame at 640 x 360 without multisampling on an M3 Max in Chrome 156, with both thread modes in each run.

- The GPU culling claims each copy's slot with an atomic add, so a draw's copies arrived in a new order in every run. Without an order pass, 24 of 24 pictures were different from each other. The order pass of this change makes S4 repeat in 12 of 12 runs, a small S5 crowd in 4 of 4 and the instancing demo in 4 of 4.
- With a fixed order, from the order pass or from the direct path that culls on the CPU, S5 lands on one of a few exact pictures. Each is the same byte for byte across runs minutes apart and across the direct path, compatibility mode and the indirect path, and either thread mode can draw any of them. Pairs of states differ by 12,034 and 11,985 pixels; rarer ones by 8 to 954. The direct path differed in 6 of 12 runs, compatibility mode in 2 of 12. WebGL2 repeated in 12 of 12, and so did every run with multisampling.
- What the engine handed the GPU was the same: the draw lists of the held frame, the settle frame and the capture held the same words in both modes apart from heap addresses, and every buffer and texture upload held the same bytes. The fine texture coordinates and depths that a probe wrote per pixel matched at every pixel.
- A probe that read each pixel's triangle number marked each 2x2 group that holds two triangles: about 16,300 pixels of S5, over every character. Between two states, 16,325 and 12,757 pixels sat in such groups, and 3,792 flipped. Apple's GPU shades the pixels of neighbouring small triangles of one draw in shared 2x2 groups, never two objects in one group, and switches between a few ways to group them. The slopes in a group, and the mip levels and highlight smoothing that come from them, move with it. Reading the triangle number did not stop the mixing.
- With half the crowd, S5 still fell into three exact states (13, 3 and 2 of 18 pictures), so the states do not come from a buffer of geometry that fills up.
- Across 29 pairs of differing pictures, the most pixels that differed was 12,108 of 230,400, 5.3 per cent, and the largest step of a channel was 43 levels of 255; most differed by 1 level.
- With FXAA, which compatibility mode draws at High where its bounce light draws, the states remain and FXAA spreads each change to the pixels beside it. In compatibility mode, S5 differed in 3 of 27 runs, each time by the same 27,393 pixels, 11.9 per cent, by up to 38 levels. On WebGPU with FXAA, it differed in none of 26 runs.

## Look

High on WebGL2 and in compatibility mode draws High's shadows, occlusion, contact shadows, bounce light, skin blur, depth of field taps, fog slices, volumetric clouds and anisotropy, where it drew Medium's before. In compatibility mode, FXAA in place of MSAA blurs thin lines a little, against bounce light, skin blur and the HDR effects that the 8-bit path cannot draw at all. Where that light draws, the HDR picture with FXAA looks better, and bloom already makes the same move. Where it would draw nothing, MSAA looks better, so the engine keeps it.

## Decision

1. The chooser holds no ceiling for a GPU path. The engine's pick, a page's preset, the `?preset=` switch, the player's pick and a start after crashes all keep their preset on every path. `quality.highest` is gone, and the demos' controls enable every preset.
2. On a device that keeps the 8-bit path only for MSAA, High's and Ultra's bounce light and skin blur move the engine to its effects' output, HDR color with FXAA, once that light will draw, as bloom does. The engine keeps HDR color for its life. Low and Medium make no such move. A page that leaves out the screen's light (`leaveOut: ['screen_light']`) draws no bounce light, so that light makes no move there.
3. On WebGL2, each shadow map, shadow tile and hero tile keeps within the device's largest texture.
4. A first run's calibration climbs to High on every path. The stored result belongs to the GPU path that measured it: a start that moves to WebGL2 after crashes calibrates there anew, and never runs what WebGPU measured.
5. The desktop preset is High on every path, and the preset check lowers it where the scene misses its target. The check measures the scene's own frames, so it judges a WebGL2 desktop as it judges a WebGPU one.
6. The upward trial to Ultra on a desktop that holds High comfortably runs on every path. This item is the builder's reading of the ruling, not the owner's words: the ruling makes Ultra a real preset on every path, and the trial is how a desktop reaches it.

7. Every image run publishes the digests of what the engine handed the GPU (`?digest=on`): each drawn frame's commands with the bytes that their addresses point at, the load frames' uploads summed without order, and the capture's list. Each thread mode must match the first mode's digests exactly, on every path and GPU. `?digest=fault` changes one byte of one upload, and a test shows that the check then fails.
8. Pictures are compared exactly as before, except where a test measured free pixel grouping. A test may name a bound for a tier and an anti-aliasing mode without multisampling: at most so many pixels, each off by at most so many levels, its own measured worst case with a small margin. The bound applies only when the page reports an Apple GPU and that anti-aliasing for the frames, between thread modes and against a reference, and two thread modes share it only when both drew with the same anti-aliasing. Every other test, tier and mode matches exactly. The bounds:

| Test | Tier and anti-aliasing | Measured on an M3 Max | Bound |
| --- | --- | --- | --- |
| `s5` | compatibility mode, FXAA (High) | 3 of 27 runs differed, each by 27,393 pixels, up to 38 levels | 30,000 pixels, 44 levels |
| `s5-single-sample` | WebGPU, none | 9 of 12 runs differed, up to 219 pixels and 20 levels | 250 pixels, 24 levels |
| `s5-single-sample` | compatibility mode, none | 7 of 12 runs differed, up to 219 pixels and 20 levels | 250 pixels, 24 levels |

S5 on WebGPU and WebGL2 draws with MSAA at High and matched in every run, as did the small crowd on WebGL2 (12 of 12) and S5 on WebGPU with FXAA (26 of 26). Every other picture test matched across thread modes in the full run on a Mac with an Apple GPU.

Rejected:

- **Keep the ceiling and say why in the menu.** The owner ruled against it: a device that can run High on WebGL2 could not pick it.
- **Keep MSAA in compatibility mode at High and leave out the light that needs HDR color.** That draws Medium's look under High's name, which the ruling forbids.
- **Start High on HDR color with FXAA.** The start cannot know whether the scene will set a light probe grid or make a scattering material, so it would trade MSAA for FXAA in scenes that gain no light.
- **Move for WebGL2's Medium bounce light too.** That would change Medium on WebGL2 devices without multisampled 16-bit floats, which the ruling does not ask for.
- **Slopes from each pixel's own triangle, from the triangle number.** They remove the states, but the shading stage would rebuild each triangle's corners per pixel, close to three more runs of the vertex shader, with new bindings for the index and vertex data. Safari lacks the triangle number, so its players keep today's slopes anyway, the cost lands on every player who has the feature, and no player ever sees two states side by side. The owner ruled against it.
- **Start a WebGL2 desktop at Medium.** The preset check measures the scene and lowers High where it misses, so a lighter start would only hide High from a desktop that holds it.

## Consequences

- `quality/chooser.ts` loses the path ceilings; `calibrationCeiling` keeps High and the memory rule. `page/calibration-store.ts` keys each result by its GPU path.
- `quality/presets.ts` decides when the light that needs HDR color will draw (`drawsHdrLight`), from the preset, the page's and the sketch's own settings, the scene's light probe grid and its scattering materials, which `scene/resources.ts` counts. `sketch/runner.ts` moves the device then, and fits shadow sizes to the device's texture limit.
- The public `Quality` interface loses `highest`. The API snapshot, the quality docs, the cookbook's quality menu, the skills and the device plans change with it.
- Image tests ask High on every path, so the WebGL2 and compatibility references are drawn again in both reference sets.
- The bounce light's records ([D-284](D-284-screen-space-bounce-light.md)) and the skin blur's ([D-153](D-153-subsurface-and-translucency.md)) state the new rule.
- Redrawing the references showed that S4 and S5 drew differently in each thread mode on a Mac's GPU without multisampling, which main does too. The culling's order of copies changes the texture slopes there. An order pass now puts the copies of the views that shade with textures in the order of their sources ([The order of culled copies](../implementation-notes.md#the-order-of-culled-copies)). S4 now repeats, and S5 lands on one of a few exact pictures ([Thread modes on Apple's GPU](#thread-modes-on-apples-gpu)).
- The order passes build behind a live start's first frame, as the other late pipelines do. Their copy sort took 5 to 11 seconds to build at a start on CI's SwiftShader, and a first frame that waited for it ran the production job to 22.4 minutes, against 17.3 to 19.0 on main. No view orders until they are built, and the still view accumulates no frame drawn before then. Hold mode and a replay ask for them with the first frame, so every held picture is ordered and the references stay as they are.
- `render/frame-digest.ts` makes the digests, which the frame replay of both paths takes under the `DigestLists` control slot, and hold mode publishes them with the GPU's maker and the anti-aliasing as `window.__null3dHeldFacts`. `tests/lib/images.ts` compares the digests and holds the bound of free pixel grouping, and `tests/image/digest-fault.spec.ts` plants the fault. Each test's bound sits in `tests/image/manifest.ts` beside its measurements. The `s5-single-sample` image test draws a small S5 crowd without multisampling.
- The tests that compare anti-aliasing modes or alpha coverage in compatibility mode turn the bounce light off, so their frames keep MSAA and the pair still tells the modes apart.
- Two tests that draw one scene must draw it differently. A pair whose pictures pass as each other under the image check fails, unless `tests/image/close-pictures.ts` names it with the reason that the two pictures stay close, and an entry that no pair needs fails too.
- The exposure meter tests draw the dark hall with the meter's floor at -6 stops, where the default floor of -4 clamped every meter to one picture. The mean, center-weighted and percentile meters now draw it differently. The downsampled meter runs on WebGPU and in compatibility mode alone, because WebGL2 meters 16 x 16 cells whatever the setting.
- The three.js comparisons in compatibility mode (`bench/lib/parity.ts`) leave out the screen's light, so the engine keeps MSAA there, as three.js does. three.js has neither contact shadows nor bounce light. The feature scenes take it on the image page, and the compared benchmark scenes on their hold pages through the pages' `?leaveOut=` switch. A scene drawn without anti-aliasing keeps the light, because its ambient occlusion needs it, and so does a benchmark scene that the checks leave out.
- The morph tests compare each path with WebGPU's picture, so in compatibility mode they turn the bounce light off and keep MSAA's edges, as the anti-aliasing tests do.
- Browser tests that took compatibility mode for an 8-bit path changed with it: the bounce light test checks that path too, the first frame's pipeline counts take High's compatibility builds, and the HDR limit test reads the sphere's center pixel, which FXAA leaves white. The bounce light's match with the bake allows 4.5 levels, from 3.89 to 4.06 measured on the three paths.
- On CI's SwiftShader, 380 core WebGPU pictures differ from their references by a few levels. Main's own drawings at the same time match this branch's byte for byte, so they come from CI's renderer, not this change, and they keep their references.
- Three WebGPU pictures that also fail on main stay as they are: demo-replay, demo-translucency and demo-vertex-updates.
