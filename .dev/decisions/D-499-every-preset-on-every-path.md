# D-499: Every preset on every GPU path

Status: decided by the owner and built. Pending: the benchmark pages' GPU times at High on WebGL2 on a Mac.

Summary: WebGPU, its compatibility mode and WebGL2 all run Low, Medium, High and Ultra, and a menu offers all four on every device. Where a path lacks a feature of a heavier preset, that preset draws the closest look the path has: compatibility mode draws High's bounce light and skin blur on HDR color with FXAA wherever that light will draw, and WebGL2 keeps shadow maps within the device's texture limit. A first run's calibration climbs to High on every path, and each path keeps its own stored result.

## Question

WebGL2 and compatibility mode ran Medium at most. A page, a switch or a player that asked for High or Ultra there got Medium's settings under High's name, and the demos' menus showed High and Ultra as unavailable. A Galaxy S24+ in Brave, which offers WebGL2 alone, could not pick High at all. Can every path run every preset, and what does each heavier value draw where the path lacks its feature?

## Rule

The owner ruled that every preset is selectable at all times on every GPU path, and that High and Ultra must really run there. Each value that a path cannot draw as WebGPU does takes the closest look that the path has, never Medium's value under another name ([hard rule 40](../../AGENTS.md#hard-rules)). A first run's calibration climbs to High on every path, never to Ultra, and the memory rule that holds a device with little memory lower stays.

## Data

Each setting of the preset table was read against the frame graph, the device limits and the shader paths of compatibility mode and WebGL2. The values below are the ones whose High or Ultra setting meets a limit there; every other setting draws the same on each path.

| Setting | High and Ultra on WebGPU | Compatibility mode | WebGL2 |
| --- | --- | --- | --- |
| Bounce light (`bounceRays`) and skin blur (`subsurfaceSamples`) | 4 and 8 rays; 17 and 25 taps | Both need HDR color, and compatibility mode cannot multisample float targets, so its MSAA draws the 8-bit path. Once High's or Ultra's light will draw, the engine moves to HDR color with FXAA, and both draw. | HDR color with MSAA where the device multisamples 16-bit floats, else the move that compatibility mode makes. |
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

## Look

High on WebGL2 and in compatibility mode draws High's shadows, occlusion, contact shadows, bounce light, skin blur, depth of field taps, fog slices, volumetric clouds and anisotropy, where it drew Medium's before. In compatibility mode, FXAA in place of MSAA blurs thin lines a little, against bounce light, skin blur and the HDR effects that the 8-bit path cannot draw at all. Where that light draws, the HDR picture with FXAA looks better, and bloom already makes the same move. Where it would draw nothing, MSAA looks better, so the engine keeps it.

## Decision

1. The chooser holds no ceiling for a GPU path. The engine's pick, a page's preset, the `?preset=` switch, the player's pick and a start after crashes all keep their preset on every path. `quality.highest` is gone, and the demos' controls enable every preset.
2. On a device that keeps the 8-bit path only for MSAA, High's and Ultra's bounce light and skin blur move the engine to its effects' output, HDR color with FXAA, once that light will draw, as bloom does. The engine keeps HDR color for its life. Low and Medium make no such move.
3. On WebGL2, each shadow map, shadow tile and hero tile keeps within the device's largest texture.
4. A first run's calibration climbs to High on every path. The stored result belongs to the GPU path that measured it: a start that moves to WebGL2 after crashes calibrates there anew, and never runs what WebGPU measured.
5. The desktop preset is High on every path, and the preset check lowers it where the scene misses its target. The check measures the scene's own frames, so it judges a WebGL2 desktop as it judges a WebGPU one.
6. The upward trial to Ultra on a desktop that holds High comfortably runs on every path. This item is the builder's reading of the ruling, not the owner's words: the ruling makes Ultra a real preset on every path, and the trial is how a desktop reaches it.

Rejected:

- **Keep the ceiling and say why in the menu.** The owner ruled against it: a device that can run High on WebGL2 could not pick it.
- **Keep MSAA in compatibility mode at High and leave out the light that needs HDR color.** That draws Medium's look under High's name, which the ruling forbids.
- **Start High on HDR color with FXAA.** The start cannot know whether the scene will set a light probe grid or make a scattering material, so it would trade MSAA for FXAA in scenes that gain no light.
- **Move for WebGL2's Medium bounce light too.** That would change Medium on WebGL2 devices without multisampled 16-bit floats, which the ruling does not ask for.
- **Start a WebGL2 desktop at Medium.** The preset check measures the scene and lowers High where it misses, so a lighter start would only hide High from a desktop that holds it.

## Consequences

- `quality/chooser.ts` loses the path ceilings; `calibrationCeiling` keeps High and the memory rule. `page/calibration-store.ts` keys each result by its GPU path.
- `quality/presets.ts` decides when the light that needs HDR color will draw (`drawsHdrLight`), from the preset, the page's and the sketch's own settings, the scene's light probe grid and its scattering materials, which `scene/resources.ts` counts. `sketch/runner.ts` moves the device then, and fits shadow sizes to the device's texture limit.
- The public `Quality` interface loses `highest`. The API snapshot, the quality docs, the cookbook's quality menu, the skills and the device plans change with it.
- Image tests ask High on every path, so the WebGL2 and compatibility references are drawn again in both reference sets.
- The bounce light's records ([D-284](D-284-screen-space-bounce-light.md)) and the skin blur's ([D-153](D-153-subsurface-and-translucency.md)) state the new rule.
- Redrawing the references showed that S4 and S5 drew differently in each thread mode on a Mac's GPU without multisampling, which main does too. The culling's order of copies changes the texture slopes there. An order pass now puts the copies of the views that shade with textures in the order of their sources ([The order of culled copies](../implementation-notes.md#the-order-of-culled-copies)). S4 now repeats. S5 still lands on one of a few exact pictures, because the GPU switches between a few ways to group pixels into 2x2 blocks; whether slopes that never read those blocks replace them is the owner's choice.
