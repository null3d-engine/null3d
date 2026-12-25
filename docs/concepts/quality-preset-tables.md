---
id: concepts/quality-preset-tables
title: Quality preset tables
generated: true
summary: "Each preset's starting devices, GPU path caps, check rules and settings."
---

# Quality preset tables

> [Quality presets](quality-presets.md) explains how the engine chooses and checks a preset. Each setting below links to the page that explains it. The engine's own [constants](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/presets.ts) make these tables; the chooser is in [chooser.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/chooser.ts) and the check in [check.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/quality/check.ts).

## Starting preset of each device

| Device | Main pointer | Smaller screen edge | Starting preset |
| --- | --- | --- | --- |
| Phone | coarse | under 600 CSS pixels | Low |
| Tablet | coarse | 600 CSS pixels or more | Medium |
| Desktop or laptop | fine | any | High |

A memory reading under 4 GB lowers the starting preset by one.

## Highest preset of each GPU path

| GPU path | Highest preset |
| --- | --- |
| WebGPU | Ultra |
| WebGPU's compatibility mode | Medium |
| WebGL2 | Medium |

## Rules of the preset check

| Rule | Value |
| --- | --- |
| Target frame rate | The display's refresh rate, at most 60 frames per second unless `targetFps` asks for more |
| A preset holds its target | At 90% of the target or more |
| A lowering is kept | When it gains 10% more frames per second; a step that gains less is taken back |
| A preset holds comfortably, for an upward trial | At 98% of the target or more |
| Wait for the scene to settle | Until nothing loads, uploads or builds for 300 ms, for 30000 ms at most |
| Warm-up before the first measurement | 3000 ms |
| Wait after each preset switch | Until the GPU has finished 2 frames within 100 ms each, for 4000 ms at most, then 500 ms |
| Frames drawn before each measurement while textures upload | Up to 2000 ms more |
| Measurement of each preset | 1500 ms |

## Settings of each preset

| Setting | Low | Medium | High | Ultra | Changes |
| --- | --- | --- | --- | --- | --- |
| [Pixel ratio cap](quality-presets.md#pixel-ratio-cap) (`maxPixelRatio`) | 1.5 | 2 | 2 | none | during play |
| [Lowest pixel ratio of the scene](quality-presets.md#a-floor-in-css-pixels) (`minPixelRatio`) | none | none | none | none | during play |
| [Lowest render scale](quality-presets.md#dynamic-resolution) (`minRenderScale`) | 0.5 | 0.6 | 0.75 | 1 | during play |
| [Highest render scale](quality-presets.md#dynamic-resolution) (`maxRenderScale`) | 1 | 1 | 1 | 1 | during play |
| [Anti-aliasing](quality-presets.md#anti-aliasing) (`antialias`) | FXAA | MSAA 4x | MSAA 4x | MSAA 4x | with the preset |
| [Moment transparency](quality-presets.md#moment-transparency) (`momentTransparency`) | no | no | no | no | with the preset |
| [Shadow cascades](shadows.md#settings) (`shadowCascades`) | 2 | 3 | 3 | 4 | with the preset |
| [Shadow map size in texels](shadows.md#settings) (`shadowMapSize`) | 1024 | 2048 | 2048 | 4096 | with the preset |
| [Shadow filter](shadows.md#filtering) (`shadowFilter`) | 3 x 3 texels | 5 x 5 texels | 5 x 5 texels | 5 x 5 texels | during play |
| [Far cascade updates](shadows.md#update-rates) (`farCascadeInterval`) | every 4th frame | every 3rd frame | every 2nd frame | every 2nd frame | during play |
| [Far cascades follow moving casters](shadows.md#update-rates) (`followMovingCasters`) | yes | yes | yes | yes | during play |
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
| [Subsurface blur of skin](../api/material-layers.md#light-under-the-surface) (`subsurfaceSamples`) | off | off | 17 taps each way | 25 taps each way | during play |
| [Screen-space reflections](post-processing.md#where-screen-space-reflections-draw) (`ssrScale`) | off | quarter resolution | half resolution | half resolution | during play |
| [Screen-space reflection steps per ray](post-processing.md#where-screen-space-reflections-draw) (`ssrSteps`) | 16 | 24 | 48 | 64 | during play |
| [Screen-space bounce light](post-processing.md#screen-space-bounce-light) (`bounceRays`) | off | off (WebGL2: 4 rays per texel) | 4 rays per texel | 8 rays per texel | during play |
| [Automatic exposure's meter](post-processing.md#where-the-meter-runs) (`exposureMeter`) | 16 x 16 cells | histogram on WebGPU, else 16 x 16 cells | histogram on WebGPU, else 16 x 16 cells | histogram on WebGPU, else 16 x 16 cells | during play |
| [Volumetric fog](environment.md#volumetric-fog) (`fogSlices`) | off, sun glow only | 32 slices | 64 slices | 96 slices | during play |
| [Reflection passes](../api/render.md#reflection-passes) (`reflectionScale`) | quarter resolution | half resolution | half resolution | full resolution | during play |
| [Reflection probe maps](environment.md#cost-of-probes) (`probeSize`) | 128 x 128 | 256 x 256 | 256 x 256 | 256 x 256 | during play |
| [Area lights per frame](../api/lights.md#area-lights) (`areaLights`) | 4 | 8 | 16 | 32 | during play |
| [Depth-fitted light clusters (WebGPU)](lighting.md#clustered-forward-shading) (`lightFit`) | no | yes | yes | yes | during play |
| [Level of detail threshold](lod.md#how-the-engine-picks-a-level) (`lodThreshold`) | 2 px | 1 px | 1 px | 1 px | during play |
| [Level of detail threshold in shadows](lod.md#shadows) (`lodShadowThreshold`) | 1 texel | 1 texel | 1 texel | 1 texel | during play |
| [Leaf card thinning starts at](lod.md#leaf-cards) (`cardThinning`) | 12 px | 12 px | 12 px | 12 px | during play |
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
| [Texture memory budget](quality-presets.md#texture-memory) (`textureMemoryMiB`) | 256 MiB | 512 MiB | 1024 MiB | 2048 MiB | during play |
| [Engine memory maximum](../api/engine.md#memory) (`memoryMaximumMiB`) | 1024 MiB | 1024 MiB | 1024 MiB | 1024 MiB | before loading |

The [Skyway showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/skyway) runs each preset on a real scene. The Island showcase overrides the presets, so it does not show these settings.
