# D-499: Every preset on every GPU path

Status: decided by the owner and built. Pending: the benchmark pages' GPU times at High on WebGL2 on a Mac, and the device runs on phones at High and Ultra on WebGL2 and in compatibility mode.

Summary: WebGPU, its compatibility mode and WebGL2 all run Low, Medium, High and Ultra, and a menu offers all four on every device. Where a path lacks a feature of a heavier preset, that preset draws the closest look the path has: compatibility mode draws High's bounce light and skin blur on HDR color with FXAA, and WebGL2 keeps shadow maps within the device's texture limit. A first run's calibration climbs to High on every path, and each path keeps its own stored result.

## Question

WebGL2 and compatibility mode ran Medium at most. A page, a switch or a player that asked for High or Ultra there got Medium's settings under High's name, and the demos' menus showed High and Ultra as unavailable. A Galaxy S24+ in Brave, which offers WebGL2 alone, could not pick High at all. Can every path run every preset, and what does each heavier value draw where the path lacks its feature?

## Rule

The owner ruled that every preset is selectable at all times on every GPU path, and that High and Ultra must really run there. Each value that a path cannot draw as WebGPU does takes the closest look that the path has, never Medium's value under another name ([hard rule 40](../../AGENTS.md#hard-rules)). A first run's calibration climbs to High on every path, never to Ultra, and the memory rule that holds a device with little memory lower stays.

## Data

Each setting of the preset table was read against the frame graph, the device limits and the shader paths of compatibility mode and WebGL2. The values below are the ones whose High or Ultra setting meets a limit there; every other setting draws the same on each path.

| Setting | High and Ultra on WebGPU | Compatibility mode | WebGL2 |
| --- | --- | --- | --- |
| Bounce light (`bounceRays`) and skin blur (`subsurfaceSamples`) | 4 and 8 rays; 17 and 25 taps | Both need HDR color, and compatibility mode cannot multisample float targets, so its MSAA draws the 8-bit path. High and Ultra start on HDR color with FXAA, and both draw. | HDR color with MSAA where the device multisamples 16-bit floats, else HDR color with FXAA. |
| Anti-aliasing (`antialias`) | MSAA 4x | The frames draw FXAA, which `engine.quality.antialias` reports; the setting keeps MSAA. | MSAA 4x |
| Exposure meter (`exposureMeter`) | Histogram | Histogram | 16 x 16 cells: WebGL2 has no compute shaders. |
| GPU occlusion culling (`gpuOcclusion`) | On | On | Off: no compute shaders. Every object draws, and the picture is the same. |
| Shadow map and hero tile (`shadowMapSize`, `heroTileSize`) | 2,048 on High, 4,096 on Ultra | 4,096 fits compatibility mode's texture limit. | The largest power of two within the device's texture limit, at least 2,048. |

Ambient occlusion, contact shadows and the effects that need HDR color need float render targets on WebGL2. A device without them draws none of these at any preset, so the preset does not change them.

How the data was produced: the quality tests (`tests/image/quality.spec.ts`) on a MacBook Pro's GPU in the pinned Chrome for Testing, through the machine's job queue, at the branch's head. All 68 tests passed. High and Ultra on WebGL2 and in compatibility mode report the preset's own settings, apart from GPU occlusion culling on WebGL2. Compatibility mode's frames draw FXAA at High and Ultra. A first run's calibration climbed from Low to High on WebGPU, in compatibility mode and on WebGL2, holding 60 frames a second at each preset on the light test scene.

## Look

High on WebGL2 and in compatibility mode draws High's shadows, occlusion, contact shadows, bounce light, skin blur, depth of field taps, fog slices, volumetric clouds and anisotropy, where it drew Medium's before. In compatibility mode, FXAA in place of MSAA blurs thin lines a little, against bounce light, skin blur and the HDR effects that the 8-bit path cannot draw at all. The HDR picture with FXAA looks better, and bloom already makes the same move during play.

## Decision

1. The chooser holds no ceiling for a GPU path. The engine's pick, a page's preset, the `?preset=` switch, the player's pick and a start after crashes all keep their preset on every path. `quality.highest` is gone, and the demos' controls enable every preset.
2. A starting preset whose light needs HDR color starts a device that keeps the 8-bit path only for MSAA on its effects' output, HDR color with FXAA. A change to High or Ultra during play moves such a device there too, as bloom does, and the engine keeps HDR color for its life.
3. On WebGL2, each shadow map, shadow tile and hero tile keeps within the device's largest texture.
4. A first run's calibration climbs to High on every path. The stored result belongs to the GPU path that measured it: a start that moves to WebGL2 after crashes calibrates there anew, and never runs what WebGPU measured.
5. The desktop preset is High on every path, and the preset check lowers it where the scene misses its target. The check measures the scene's own frames, so it judges a WebGL2 desktop as it judges a WebGPU one.
6. The upward trial to Ultra on a desktop that holds High comfortably runs on every path.

Rejected:

- **Keep the ceiling and say why in the menu.** The owner ruled against it: a device that can run High on WebGL2 could not pick it.
- **Keep MSAA in compatibility mode at High and leave out the light that needs HDR color.** That draws Medium's look under High's name, which the ruling forbids.
- **Start a WebGL2 desktop at Medium.** The preset check measures the scene and lowers High where it misses, so a lighter start would only hide High from a desktop that holds it.

## Consequences

- `quality/chooser.ts` loses the path ceilings; `calibrationCeiling` keeps High and the memory rule. `page/calibration-store.ts` keys each result by its GPU path.
- `page/limits.ts` starts a device on its effects' output for a preset's HDR light (`effectsAtStart`); `sketch/runner.ts` keeps it and moves a device there when a preset change brings that light, and fits shadow sizes to the device's texture limit.
- The public `Quality` interface loses `highest`. The API snapshot, the quality docs, the cookbook's quality menu, the skills and the device plans change with it.
- Image tests ask High on every path, so the WebGL2 and compatibility references are drawn again in both reference sets.
- The bounce light's records ([D-284](D-284-screen-space-bounce-light.md)) and the skin blur's ([D-153](D-153-subsurface-and-translucency.md)) state the new rule.
