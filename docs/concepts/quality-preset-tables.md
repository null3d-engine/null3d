---
id: concepts/quality-preset-tables
title: Quality preset tables
generated: true
summary: "Each preset's starting devices, GPU path caps, calibration rules and settings."
---

# Quality preset tables

> [Quality presets](quality-presets.md) explains how the engine chooses and calibrates a preset. Each setting below links to the page that explains it. The engine's own [constants](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/presets.ts) make these tables; the chooser is in [chooser.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/chooser.ts), the calibration's times and waits in [check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/check.ts), and its time limit and the target frame rate in [target.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/target.ts).

## Starting preset of each device

| Device | Main pointer | Smaller screen edge | Starting preset |
| --- | --- | --- | --- |
| Phone | coarse | under 600 CSS pixels | Low |
| Tablet | coarse | 600 CSS pixels or more | Medium |
| Desktop or laptop | fine | any | High |

A memory reading under 4 GB lowers the starting preset by one, and so does a reading of 4 GB on a tablet.

## Highest preset of each GPU path

| GPU path | Highest preset |
| --- | --- |
| WebGPU | Ultra |
| WebGPU's compatibility mode | Medium |
| WebGL2 | Ultra |

WebGPU's compatibility mode runs on a reduced GPU, so it stops at Medium.

## Rules of the calibration

| Rule | Value |
| --- | --- |
| Target frame rate | A minimum of 60 frames per second, or the display's refresh rate where that is lower, unless `targetFps` sets another |
| A preset holds its target | At 90% of the target or more |
| A step down is kept | When it gains 10% more frames per second; a step that gains less is taken back |
| Wait for the scene to settle | Until nothing loads, uploads or builds for 300 ms, for 10000 ms at most |
| Time limit, from the settled scene | 6000 ms |
| Time past the limit, to measure the next lighter preset after a clear miss | 2000 ms at most |
| Warm-up before the first measurement | 500 ms |
| Wait after each preset switch | Until the GPU has finished 2 frames within twice the target's frame time each (100 ms at least), for 4000 ms at most, then 250 ms |
| Frames drawn before each measurement while textures upload | Up to 2000 ms more |
| Measurement of each preset | 750 ms |
| Lasting headroom that calibrates again at the next start | 30000 ms without a break: every setting of the preset on, the frames at the target, the GPU's time per frame within 60% of the frame's time on average where the GPU times its frames, else its delay less the time that the news of a finish takes, or 50% of the frames or more within it on WebGL2; at most 1 in 20 quarter seconds over that, and the last 8 quarter seconds never over it together |
| Age that calibrates again | 28 days, and 5 starts that ran the result |
| Back-off after a calibration again that ends where it began | Each wait doubles, up to 16 times |

## Settings of each preset

| Setting | Low | Medium | High | Ultra | Changes |
| --- | --- | --- | --- | --- | --- |
| [Pixel ratio cap](quality-presets.md#pixel-ratio-cap) (`maxPixelRatio`) | 1.5 | 2 | 2 | none | during play |
| [Lowest pixel ratio of the scene](quality-presets.md#a-floor-in-css-pixels) (`minPixelRatio`) | none | none | none | none | during play |
| [Lowest render scale](quality-presets.md#dynamic-resolution) (`minRenderScale`) | 0.5 | 0.6 | 0.75 | 1 | during play |
| [Highest render scale](quality-presets.md#dynamic-resolution) (`maxRenderScale`) | 1 | 1 | 1 | 1 | during play |
| [Anti-aliasing](quality-presets.md#anti-aliasing) (`antialias`) | FXAA | FXAA | FXAA | MSAA 4x | with the preset |
| [Moment transparency](quality-presets.md#moment-transparency) (`momentTransparency`) | no | no | no | no | with the preset |
| [Shadow cascades](shadows.md#settings) (`shadowCascades`) | 2 | 3 | 3 | 4 | with the preset |
| [Shadow map size in texels](shadows.md#settings) (`shadowMapSize`) | 1024 | 2048 | 2048 | 4096 | with the preset |
| [Shadow filter](shadows.md#filtering) (`shadowFilter`) | 3 x 3 texels | 5 x 5 texels | 5 x 5 texels | 5 x 5 texels | during play |
| [Soft shadow samples](shadows.md#soft-edges-that-follow-the-distance) (`softShadowSamples`) | off | 16 | 24 | 32 | during play |
| [Height-map shadow steps](shadows.md#shadows-from-a-height-map) (`landShadowSteps`) | off | 20 | 24 | 32 | during play |
| [Far cascade updates](shadows.md#update-rates) (`farCascadeInterval`) | every 4th frame | every 3rd frame | every 2nd frame | every 2nd frame | during play |
| [Far cascades follow moving casters](shadows.md#update-rates) (`followMovingCasters`) | yes | yes | yes | yes | during play |
| [Kept maps of still casters](shadows.md#update-rates) (`keepStillShadows`) | no | no | yes | yes | during play |
| [Far-animation updates](../api/animation.md#crowds) (`farAnimationInterval`) | every 4th frame | every 4th frame | every 2nd frame | every frame | during play |
| [Blend between shadow cascades](shadows.md#blending-between-cascades) (`shadowCascadeBlend`) | 10% of each cascade | 10% of each cascade | 10% of each cascade | 10% of each cascade | during play |
| [Sun cast shadows](quality-presets.md#the-lowest-quality-tier) (`castShadows`) | yes | yes | yes | yes | during play |
| [Spot and point light shadow tiles](shadows.md#which-lights-get-tiles) (`shadowTiles`) | 4 | 8 | 16 | 24 | with the preset |
| [Shadow tile size in texels](shadows.md#which-lights-get-tiles) (`shadowTileSize`) | 512 | 512 | 1024 | 1024 | with the preset |
| [Hero shadow tile size in texels](shadows.md#a-hero-shadow) (`heroTileSize`) | 1024 | 2048 | 2048 | 4096 | with the preset |
| [Point light shadows](shadows.md#spot-and-point-light-shadows) (`pointLightShadows`) | no | no | yes | yes | with the preset |
| [Bloom's largest level in texels on the short side](post-processing.md#the-size-of-the-base) (`bloomSize`) | 64 | 512 | 512 | 512 | during play |
| [Bloom](post-processing.md#bloom) (`bloom`) | yes | yes | yes | yes | during play |
| [Ambient occlusion](post-processing.md#where-ambient-occlusion-draws) (`aoScale`) | off | off | half resolution | half resolution | during play |
| [Contact shadows](shadows.md#contact-shadows) (`contactShadowSteps`) | off | off (WebGL2: 4 steps at half resolution) | 8 steps at half resolution | 16 steps at half resolution | during play |
| [Depth of field](post-processing.md#where-depth-of-field-draws) (`dofSamples`) | off | 22 taps at half resolution | 43 taps at half resolution | 71 taps at half resolution | during play |
| [Motion blur](post-processing.md#where-motion-blur-draws) (`motionBlurSamples`) | 6 taps | 10 taps | 16 taps | 24 taps | during play |
| [Subsurface light under the surface](../api/material-layers.md#light-under-the-surface) (`subsurfaceSamples`) | lookup form | lookup form | 17 taps each way | 25 taps each way | during play |
| [Screen-space reflections](post-processing.md#where-screen-space-reflections-draw) (`ssrScale`) | off | quarter resolution | half resolution | half resolution | during play |
| [Screen-space reflection steps per ray](post-processing.md#where-screen-space-reflections-draw) (`ssrSteps`) | 16 | 24 | 48 | 64 | during play |
| [Screen-space bounce light](post-processing.md#screen-space-bounce-light) (`bounceRays`) | off | off | 4 rays per texel | 8 rays per texel | during play |
| [Automatic exposure's meter](post-processing.md#where-the-meter-runs) (`exposureMeter`) | 16 x 16 cells | histogram on WebGPU, else 16 x 16 cells | histogram on WebGPU, else 16 x 16 cells | histogram on WebGPU, else 16 x 16 cells | during play |
| [Volumetric fog](environment.md#volumetric-fog) (`fogSlices`) | off, sun glow only | 32 slices | 64 slices | 96 slices | during play |
| [Reflection passes](../api/render.md#reflection-passes) (`reflectionScale`) | quarter resolution | half resolution | half resolution | full resolution | during play |
| [Reflection probe maps](environment.md#cost-of-probes) (`probeSize`) | 128 x 128 | 256 x 256 | 256 x 256 | 256 x 256 | during play |
| [Area lights per frame](../api/lights.md#area-lights) (`areaLights`) | 4 | 8 | 16 | 32 | during play |
| [Depth-fitted light clusters (WebGPU)](lighting.md#clustered-forward-shading) (`lightFit`) | no | yes | yes | yes | during play |
| [Level of detail threshold](lod.md#how-the-engine-picks-a-level) (`lodThreshold`) | 2 px | 1 px | 1 px | 1 px | during play |
| [Level of detail threshold in shadows](lod.md#shadows) (`lodShadowThreshold`) | 1 texel | 1 texel | 1 texel | 1 texel | during play |
| [Leaf card thinning starts at](lod.md#leaf-cards) (`cardThinning`) | 12 px | 12 px | 12 px | 12 px | during play |
| [Pixel ratio that leaf card thinning counts up to](lod.md#leaf-cards) (`cardPixelRatio`) | 1 | 2 | 2 | 1 | during play |
| [Distance band fades](lod.md#fading-between-levels) (`lodFade`) | no | yes | yes | yes | during play |
| [Physical sky](../api/environment.md#the-physical-sky) (`physicalSky`) | the analytic sky stands in | from its tables | from its tables | from its tables | during play |
| [Cloud march steps](../api/environment.md#environments-cube-maps-and-the-sky) (`cloudSteps`) | flat layer | flat layer | 32 | 48 | during play |
| [Frame-budget governor](quality-presets.md#the-frame-budget-governor) (`governor`) | on phones and tablets | on phones and tablets | on phones and tablets | on phones and tablets | during play |
| [Governor raises the level threshold](quality-presets.md#the-frame-budget-governor) (`governorLevels`) | yes | yes | yes | yes | during play |
| [Depth prepass](quality-presets.md#the-depth-prepass) (`depthPrepass`) | no (WebGL2: yes) | no (WebGL2: yes) | no (WebGL2: yes) | no (WebGL2: yes) | during play |
| [GPU occlusion culling (WebGPU)](culling.md#gpu-occlusion-culling-on-webgpu) (`gpuOcclusion`) | no | no | yes | yes | at the start |
| [Morph targets per object on WebGL2](../api/animation.md#morph-targets) (`morphTargets`) | 8 | 16 | 32 | 64 | with the preset |
| [Software occlusion culling (WebGL2)](culling.md#software-occlusion-culling-on-webgl2) (`softwareOcclusion`) | no | no | no | no | during play |
| [Parallax occlusion mapping](../api/materials.md#relief) (`parallax`) | no | yes | yes | yes | during play |
| [Soft particles](../api/particles.md#soft-particles) (`softParticles`) | no | yes | yes | yes | during play |
| [Anisotropic filtering cap](quality-presets.md#texture-filtering-and-uploads) (`maxAnisotropy`) | 2x | 4x | 8x | 16x | during play |
| [Texture uploads per frame](quality-presets.md#texture-filtering-and-uploads) (`uploadBytesPerFrame`) | 2 MiB | 4 MiB | 8 MiB | 16 MiB | during play |
| [Texture memory limit](quality-presets.md#texture-memory) (`textureMemoryMiB`) | 256 MiB | 512 MiB | 1,024 MiB | none | during play |
| [Geometry memory limit](quality-presets.md#fixed-limits) (`geometryMemoryMiB`) | 128 MiB | 256 MiB | 512 MiB | none | during play |
| [Shadow map memory limit](quality-presets.md#fixed-limits) (`shadowMemoryMiB`) | 16 MiB | 72 MiB | 256 MiB | none | during play |
| [Canvas pixel limit](quality-presets.md#fixed-limits) (`maxPixels`) | 3,686,400 | 8,294,400 | 20,358,144 | none | during play |
| [Engine memory maximum](../api/engine.md#memory) (`memoryMaximumMiB`) | 1024 MiB | 1024 MiB | 1024 MiB | 1024 MiB | before loading |

The [Skyway showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/skyway) runs each preset on a real scene. The Island showcase overrides the presets, so it does not show these settings.
