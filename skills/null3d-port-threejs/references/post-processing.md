# Porting post-processing

three.js chains full-screen passes, each reading and writing the whole screen. null3D has a built-in chain: an HDR scene buffer, ambient occlusion at half size before the opaque pass, and mip-chain bloom. Custom effects run after the scene and before bloom, on HDR color; the engine joins per-pixel effects into few passes. One final pass then merges bloom, tone mapping, FXAA, dithering, outlines, color grading, the vignette and sharpening. You port settings, and custom shaders as effects. Engine docs: `porting/threejs-postprocessing`, `api/post`, `concepts/post-processing`, `concepts/backends`.

The HDR scene buffer, the final pass and `post.set({ toneMapping, exposure })` are built. So are `bloom`, `ao`, `dof`, `motionBlur`, `outline`, `lut`, `vignette`, `sharpen`, custom effects with `post.addEffect` and custom tone curves. Scene passes that render into a texture (`render.addPass({ kind: 'scene' })` with `textures.fromPass`) are built, so `WebGLRenderTarget` render-to-texture ports. So are reflection passes (`render.addPass({ kind: 'reflection', plane })`), which `Reflector`, `Water` and `Water2`'s reflection port to. So are full-screen passes of your own WGSL (`render.addPass({ kind: 'fullscreen' })`), for a `ShaderPass` that writes a render target of its own, and effects that read textures. Port a `ShaderPass` in the composer's chain as a custom effect. The port's report lists each effect it dropped.

## Contents

1. Porting method
2. three.js EffectComposer passes
3. pmndrs postprocessing effects
4. three.js WebGPU post nodes (TSL)
5. Bloom settings
6. Custom effects
7. Tone curves
8. Traps

## 1. Porting method

1. Write down the original chain in order, with each pass's parameters.
2. Delete `EffectComposer`, `RenderPass`, `OutputPass`, `GammaCorrectionShader` and `composer.render()`.
3. Match tone mapping and exposure first: `post.set({ toneMapping, exposure })`. `ACESFilmicToneMapping`, `AgXToneMapping` and `NeutralToneMapping` become `'aces'`, `'agx'` and `'neutral'`, with the same formulas. `LinearToneMapping` and `NoToneMapping` both become `'none'`; `NoToneMapping` ignores `toneMappingExposure`, so keep `exposure` at 1 for it. Copy `toneMappingExposure` to `exposure` unchanged: null3D applies it to each light, which gives the same image. `ReinhardToneMapping` and `CineonToneMapping` become the `reinhard` and `cineon` curves of `@null3d/three-compat` (section 7), and `CustomToneMapping` becomes a custom tone curve (section 7).
4. Add effects one at a time with `post.set`, and compare parity images after each.
5. Port each custom `ShaderPass` last, as a custom effect with `post.addEffect` (section 6).

## 2. three.js EffectComposer passes

On a phone or tablet whose WebGPU device reports no transient attachments, FXAA smooths the scene in place of MSAA at every preset, because the multisampled targets stay in memory there. The rows below that name MSAA give FXAA on such a device.

| Pass and parameters | null3D | Notes |
| --- | --- | --- |
| `RenderPass(scene, camera)` | Nothing | The scene pass is built in |
| `OutputPass` | Nothing | The engine's final pass tone maps and converts to sRGB for the display once |
| `GammaCorrectionShader`, `SRGBShader` in a `ShaderPass` | Delete | Keeping it applies gamma twice |
| `UnrealBloomPass(resolution, strength, radius, threshold)` | `bloom: { intensity, threshold, knee: 0.01, blend: 'add', weights }` | A mip chain, so map the settings (section 5). `resolution` is not needed: bloom takes the canvas's size |
| `GTAOPass` with `updateGtaoMaterial({ radius, thickness, distanceExponent, distanceFallOff, scale, samples })` | `ao: { radius, thickness, distanceExponent, distanceFalloff, scale, samples }` | The settings keep their names; `blendIntensity` becomes `intensity`. null3D's search is its own, with each depth sample a slab as deep as `thickness`, 0.1 by default, so keep `radius` and `scale` and tune `thickness` by eye. Add `quality.set({ aoScale: 0.5 })` where phones and tablets should draw it |
| `SSAOPass` (`kernelRadius`, `minDistance`, `maxDistance`) | `ao: { radius, intensity }` | Start with radius in world units about the original kernel radius, and tune `thickness` by eye |
| `SAOPass`, N8AO | `ao: { radius, intensity }` | Same |
| `FXAAPass`, `ShaderPass(FXAAShader)` | `createEngine({ antialias: 'fxaa' })` on the page | FXAA runs inside the final pass; every preset below Ultra uses it |
| `SMAAPass` | `createEngine({ antialias: 'msaa' })`, or FXAA, which every preset below Ultra uses | No SMAA |
| `SharpenNode`, the `sharpen()` node (`sharpness`, `denoise`) | `sharpen: 2^-sharpness` | The same RCAS in the final pass, so no render target and no pass of its own. three.js's default of 0.2 is `sharpen: 0.87`, where 1 is the most and 0 is off. Noise damping is always on, which three.js has only with `denoise: true` |
| `TAARenderPass`, `SSAARenderPass` | Delete, and pass `createEngine({ antialias: 'msaa' })` for the same 4 samples: every preset below Ultra uses FXAA. A moving view may turn on `post.set({ taa })`. | A view that holds still blends jittered frames into a sharper picture by itself, then stops drawing, so `sampleLevel` has no setting. Views with bloom, outlines or automatic exposure keep the preset's mode alone unless the sketch turns on the temporal resolve |
| `TRAANode`, `TAAUNode` | `createEngine({ antialias: 'msaa' })`, because every preset below Ultra uses FXAA, and `post.set({ taa })` for a moving view | null3D has no temporal upscaler. The temporal resolve is off by default and no preset turns it on. `TAAUNode` turned MSAA off for its own samples; here MSAA or FXAA smooths the edges, and the render scale gives the speed on phones |
| `OutlinePass` (`visibleEdgeColor`, `hiddenEdgeColor`, `edgeStrength`, `edgeThickness`, `edgeGlow`, `pulsePeriod`, `selectedObjects`) | `createOutlinePass(ctx, { color, hiddenColor, strength, thickness, glow, pulsePeriod })` from `@null3d/three-compat`, or `outline: { color, hiddenColor, width }` and `mesh.setOutlined(true)` for the crisp line | The add-on draws the soft edge, the glow and the pulse: `visibleEdgeColor` and `hiddenEdgeColor` become `color` and `hiddenColor`, and `edgeStrength`, `edgeThickness`, `edgeGlow` and `pulsePeriod` keep their values as `strength`, `thickness`, `glow` and `pulsePeriod`. It turns the crisp line off. The pattern texture has no setting, and `downSampleRatio` is fixed at 2. For the crisp line, `width` is about 2 × `edgeThickness`, and `hiddenColor: [0.1, 0.04, 0.02]` keeps three.js's dark brown hidden line. Select a model with `setOutlined` on its copy from `scene.instantiate`. One style covers every outlined mesh in either form |
| `LUTPass` with `LUTCubeLoader` or `LUT3dlLoader` | `lut: await assets.loadLut(url)`, `lutIntensity` | `intensity` becomes `lutIntensity`. The table grades after the tone mapping, as after `OutputPass`. `LUTImageLoader` strips: export a `.cube` file. A `Data3DTexture` that code fills becomes `lut: await assets.lutFromData({ size, data })`, floats from 0 to 1 in the same order (divide 8-bit values by 255) |
| No three.js twin (`LiftGammaGain`, `SplitToning` or another color tool's look) | `grading: { whiteBalance, lift, gamma, gain, saturation, splitToning }` | A job worker bakes the values into a table of its own, which the final pass applies before a `lut`. Take the numbers from the grade the port must match, or load its `.cube` file as a `lut` instead |
| `ShaderPass(VignetteShader)` (`offset`, `darkness`) | `vignette: { size: offset, intensity: darkness }` under ACES; under AgX, `vignette: { size: offset, intensity: Math.min(darkness, 1), falloff: 3 }` | null3D darkens HDR color before the tone curve, so bright corners darken instead of turning gray. Under ACES the default `falloff` of 2 gives a close match. With `darkness` below 1, three.js also lifts dark corners toward a gray: list that as a visible difference |
| `BokehPass` (`focus`, `aperture`, `maxblur`) | `dof: { focusDistance: focus, aperture, maxBlur }`, with `camera.setFocalLength(mm)` | A camera's lens: `aperture` is an f-number (try 2.8, lower blurs more), and the focal length is the camera's. `maxblur` is a share of the width; `maxBlur` of the height, so multiply by the aspect ratio. Near and far fields blur apart, so sharp edges spread no halo: list that as a visible difference. It draws where `dofSamples` is above 0: Medium and up, or `quality.set({ dofSamples: 16 })` on Low |
| `SSRPass` (`maxDistance`, `thickness`, `opacity`, `selects`), the WebGPU `ssr()` node | `ssr: { maxDistance, thickness, intensity: opacity }`, with `quality.set({ ssrScale: 0.5 })` where phones should draw it | Reflections take the place of the environment's, through the material's Fresnel term, where `SSRPass` adds them over the image. Smooth materials reflect: `selects` and `blur` have no setting, and `maxRoughness` sets how rough a reflecting surface may be. Give the scene an environment, which shows where rays miss. `resolutionScale` becomes `ssrScale` |
| `ReflectorForSSRPass` (`groundReflector`) | A reflection pass for the flat floor | It wins over the screen's reflections on its plane |
| `FilmPass`, `GlitchPass`, `HalftonePass`, `DotScreenPass`, `RenderPixelatedPass` | `post.addEffect`, one effect each | Port the shader as in section 6. Grain sized for display color looks weaker on HDR color: tune it by eye. `GlitchPass`'s random texture becomes the effect's texture, or `null3d::noise` |
| `AfterimagePass` | No port | It blends in the frame before, which an effect cannot read. List it as dropped |
| `ShaderPass(customShader)` | `post.addEffect({ wgsl, uniforms, order })` | Section 6; GLSL to WGSL: `references/shaders.md` |
| A streak or glare pass that blurs the bright parts on its own | `post.addEffect({ wgsl, bloomLevel })` with WGSL that calls `effectBloom(input.uv)` | The effect reads a level of bloom's chain instead of blurring the picture again, so it costs one texture read. Level 0 is the narrowest glow. A level's width is a share of the picture's shorter side, so space several reads by such a share, not by pixels |
| `ClearPass`, `MaskPass`, `TexturePass` | A full-screen pass of your own WGSL, if still needed | Masks usually become layers |

## 3. pmndrs postprocessing effects

| Effect | null3D |
| --- | --- |
| `EffectComposer`, `RenderPass`, `EffectPass` | Nothing: settings go in `post.set`, and custom effects in `post.addEffect` |
| `BloomEffect` (`intensity`, `luminanceThreshold`, `luminanceSmoothing`, `radius`, `levels`, `mipmapBlur`) | `bloom: { intensity, threshold: luminanceThreshold, knee: luminanceSmoothing, blend: 'screen', weights }`, mapped (section 5). `mipmapBlur: false` (Kawase) has no match: map it as the mip blur and list the difference |
| `ToneMappingEffect` (`mode`) | `toneMapping`. `REINHARD`, `REINHARD2`, `CINEON`, `OPTIMIZED_CINEON` and `UNCHARTED2` become a custom tone curve (section 7), with their settings as constants |
| `ToneMappingEffect` with `REINHARD2_ADAPTIVE` (`adaptationRate`, `middleGrey`), `AdaptiveLuminancePass`, three.js's old `AdaptiveToneMappingPass` | `autoExposure: { metering: 'mean', speedUp, speedDown, compensation }`, plus the custom Reinhard curve. `adaptationRate` becomes about `speedUp` and `speedDown`, and `middleGrey` the `compensation`, `log2(middleGrey / 0.18)` stops. null3D weights the center and meters on the GPU, so the exposure differs a little: list it |
| `SMAAEffect`, `FXAAEffect` | `createEngine({ antialias: 'msaa' })`, or FXAA, which every preset below Ultra uses |
| `VignetteEffect` (`offset`, `darkness`) | As `VignetteShader` for the `ESKIL` technique; for the default technique, tune `intensity` and `size` by eye |
| `SSAOEffect`, N8AO | `ao` |
| `LUT3DEffect` | `lut: await assets.loadLut(url)` |
| `ChromaticAberrationEffect`, `NoiseEffect`, `ScanlineEffect`, `PixelationEffect` | `post.addEffect`, section 6. Effects that read only their own pixel join into one pass, so each can stay an effect of its own |
| `DepthOfFieldEffect` (`worldFocusDistance`, `bokehScale`, `target`) | `dof: { focusDistance, maxBlur, aperture }`: `worldFocusDistance` becomes `focusDistance`, a `target` becomes `focusPoint`, and `bokehScale` becomes `maxBlur` with `aperture`, tuned by eye |
| `GodRaysEffect` | `scene.setFog({ color, density, heightFalloff, volumetric: { intensity, anisotropy } })`: the scene's fog lit by the sun and lamps through their shadows, so rays also come from shadows off the screen. Set the fog's density low where the scene had no fog. It draws where the quality setting `fogSlices` is above 0: Medium and up |
| `SSREffect` | `ssr`, mapped as `SSRPass` |
| `OutlineEffect` (`visibleEdgeColor`, `hiddenEdgeColor`, `xRay`, `resolutionScale`, `blur`, `pulseSpeed`) | `outline: { color, hiddenColor, width }`: a crisp line. `visibleEdgeColor` becomes `color` and `hiddenEdgeColor` becomes `hiddenColor`; `xRay: false` becomes `hiddenColor: false`. The edge is one texel of the effect's mask, so `width` is about 1 / `resolutionScale` (2 at the default 0.5). `blur` and `pulseSpeed` have no setting: list them as visible differences |
| `SelectiveBloomEffect` | Selective bloom through emissive strength and the bloom threshold |

## 4. three.js WebGPU post nodes (TSL)

| three.js | null3D |
| --- | --- |
| `new PostProcessing(renderer)`, `pass(scene, camera)`, `postProcessing.outputNode = ...` | `post.set`, and `post.addEffect` for custom nodes |
| `bloom(node, strength, radius, threshold)` | `bloom: { ..., blend: 'add' }`, mapped as `UnrealBloomPass` at a third of the intensity (section 5) |
| `fxaa(node)`, `smaa(node)` | FXAA, which every preset below Ultra uses, or `createEngine({ antialias: 'msaa' })` |
| `ao(...)`, `gtao(...)` | `ao` |
| `dof(node, viewZ, focus, aperture, maxblur)` | `dof: { focusDistance: focus, aperture, maxBlur }`, mapped as `BokehPass` |
| `motionBlur(node, velocity, samples)` | `motionBlur: { shutter, maxBlur }`. The engine finds the motion itself, so drop the `velocity` output of the scene pass. The node blurs along each frame's whole motion; `shutter` is a fixed time in sixtieths of a second, so `shutter: 1` matches it at 60 frames a second |
| `ssr(...)` | `ssr`, mapped as `SSRPass`; `resolutionScale` becomes `ssrScale`, and `quality` becomes `ssrSteps` |
| Custom node graphs on the scene color | A custom effect in WGSL, section 6. The pass's color node becomes `input.color` or `effectColor(uv)`, and its depth node `effectDepth(uv)` |

## 5. Bloom settings

null3D's bloom is a chain of 10 mip levels sized on the canvas's shorter side, so its glow is a share of the screen (`concepts/post-processing`). three.js's glow spans a number of pixels. No setting carries over one to one: map them. The match holds at one canvas size; on a larger screen null3D's glow looks wider, and on a smaller one narrower. Say so in the port's report.

1. Ask for the app's usual canvas: its shorter side in device pixels (CSS pixels times the pixel ratio that the preset allows). Use 1080 when unknown.
2. At 1080, read the tables below. Otherwise run the script, which fits the same way at any size and prints the settings as JSON:

```sh
node <this-skill-dir>/scripts/map-bloom.mjs unreal --strength 1.5 --radius 0.4 --threshold 0.85 --canvas 1440
node <this-skill-dir>/scripts/map-bloom.mjs node --strength 1 --radius 0.5 --threshold 0
node <this-skill-dir>/scripts/map-bloom.mjs pmndrs --intensity 1 --luminance-threshold 0.9 --radius 0.85 --canvas 720
```

3. Between table rows, interpolate the weights linearly by radius.
4. Keep the source's threshold. Keep `blend`: `'add'` for `UnrealBloomPass` and `bloom()`, `'screen'` for pmndrs. The engine's default, `'mix'`, keeps the image's light; offer it to the user as an option, not as the port.

<!-- null3d:bloom-table:start -->
`UnrealBloomPass`, for a canvas whose short side is 1080 device pixels. Set `blend: 'add'` and `knee: 0.01`, and keep the threshold. Multiply the intensity by `strength`.

| `radius` | Intensity per unit of `strength` | `weights` |
| --- | --- | --- |
| 0 | 8.809 | `[0.044, 0.284, 0.16, 0.158, 0.144, 0.1, 0.084, 0.026, 0, 0]` |
| 0.25 | 8.788 | `[0.035, 0.228, 0.138, 0.141, 0.153, 0.106, 0.143, 0.056, 0, 0]` |
| 0.5 | 8.766 | `[0.026, 0.171, 0.117, 0.124, 0.161, 0.112, 0.202, 0.086, 0, 0]` |
| 0.75 | 8.744 | `[0.026, 0.094, 0.106, 0.122, 0.139, 0.149, 0.244, 0.12, 0, 0]` |
| 1 | 8.723 | `[0.023, 0.041, 0.062, 0.096, 0.153, 0.221, 0.243, 0.151, 0.01, 0]` |

pmndrs `BloomEffect` with `mipmapBlur` and 8 levels, for the same canvas. Set `blend: 'screen'`. The threshold is `luminanceThreshold` and the knee is `luminanceSmoothing`. Multiply the intensity by `intensity`.

| `radius` | Intensity per unit of `intensity` | `weights` |
| --- | --- | --- |
| 0.6 | 1 | `[0.323, 0.342, 0.117, 0.087, 0.057, 0.027, 0.02, 0.026, 0, 0]` |
| 0.7 | 1 | `[0.242, 0.286, 0.128, 0.102, 0.08, 0.043, 0.041, 0.078, 0, 0]` |
| 0.85 | 1.001 | `[0.132, 0.135, 0.126, 0.102, 0.057, 0.038, 0.149, 0.24, 0.021, 0]` |
| 0.95 | 1.001 | `[0.044, 0.051, 0.045, 0.056, 0.038, 0, 0.115, 0.652, 0, 0]` |
<!-- null3d:bloom-table:end -->

For the `bloom()` node, take `UnrealBloomPass`'s row and divide the intensity by 3: the node returns the glow alone, and the port adds it.

null3D's bloom compresses light far above the threshold (`api/post`); three.js takes all of it. A source far past white, such as a sun's disc or an emissive of thousands, glows less widely after the port. List it in the port's report.

## 6. Custom effects

A custom effect is WGSL that declares `fn effect(input: EffectInput) -> vec4f`. The engine runs it once for each pixel, in a full-screen pass that it shares with the per-pixel effects after it. Engine docs `porting/threejs-postprocessing` hold a worked `RGBShiftShader` port and a depth fog. Port a `ShaderPass` in these steps:

1. Translate the fragment shader (`references/shaders.md`). `texture2D(tDiffuse, vUv)` becomes `input.color`. A read at another place becomes `effectColor(uv)`, and an exact texel `effectPixel(vec2i(p))`. `resolution` and `time` uniforms become `input.size` and `input.time`.
2. Depth reads become `effectDepth(uv)`, which is reversed: 1 at the near plane, 0 at the far plane and where nothing drew. `perspectiveDepthToViewZ(...)` becomes `effectViewPosition(uv).z`, and `-viewZ` becomes `effectDistance(uv)`.
3. Flip vertical math: `input.uv` and `input.pixel` start at the top left. `vUv.y` becomes `1.0 - input.uv.y`, and `gl_FragCoord.y` becomes `input.size.y - input.pixel.y`.
4. Declare the uniforms once, as `struct Uniforms { ... }`, and read them as `uniforms.name`. Types: `f32`, `i32`, `u32`, `vec2f`, `vec3f`, `vec4f`, up to 32 floats. A `vec3f` takes a `'#rrggbb'` color too. Other textures become `var name: texture_2d<f32>;` with the effect's `textures` option; a render target's texture becomes a pass's `textures.fromPass(pass)`, sampled at `effectPassUv(uv)`. A reflection pass's texture on the HDR WebGPU path starts at the top row instead: sample it at `uv`. An effect with textures draws in a pass of its own.
5. Pass the WGSL to `post.addEffect({ wgsl, uniforms, order })`. It must be a template literal after `/* wgsl */`, or a `.wgsl` import; plain text throws E1215. A wrong uniform name fails the type check, and throws E1216 at run time.
6. `pass.uniforms.x.value = v` becomes `post.setEffectUniform(fx, 'x', v)`, which allocates nothing. `pass.enabled = false` becomes `post.removeEffect(fx)`.
7. Keep the chain's order with `order`: effects run from the lowest to the highest, and ties in the order they were added. At most 8 run at once; a ninth throws E1213.
8. Keep each look an effect of its own: the engine joins the ones that read only their own pixel. Put an effect that reads other pixels, such as a blur, first in its chain, since it starts a new pass. Add the effects before the first frame: on WebGL2 in Chrome on Android, effects added later stay a pass each.

```ts
// three.js ShaderPass: uniform float amount; tDiffuse; vUv
// gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb * (1.0 - amount * length(vUv - 0.5)), 1.0);
const darken = post.addEffect({
  wgsl: /* wgsl */ `
    struct Uniforms { amount: f32 }

    fn effect(input: EffectInput) -> vec4f {
      let c = input.color;
      return vec4f(c.rgb * (1.0 - uniforms.amount * length(input.uv - vec2f(0.5))), c.a);
    }`,
  uniforms: { amount: 0.6 },
});
post.setEffectUniform(darken, 'amount', 0.8);   // pass.uniforms.amount.value = 0.8
```

This example is symmetric, so the uv flip does not matter here. It keeps the alpha: `input.color` holds color multiplied by its coverage, which alpha holds.

Some chains render into render targets of their own, such as a blur at half size that a later pass adds back. Each such step becomes a full-screen pass: `render.addPass({ kind: 'fullscreen', wgsl, writes, scale: 0.5, input: 'sceneColor', textures })`. It runs an effect's WGSL into a texture of its own. Its `input.uv` belongs to its own texture, and `effectInputSize()` gives the input image's size. The effect that composites reads the pass's texture through `textures`. `OutlinePass`'s soft glow ports this way, and `@null3d/three-compat`'s `createOutlinePass` builds it with the `OutlinePass` settings (section 2). A pass with `input: 'outlineMask'` blurs the mask, and `post.set({ outline: { width: 0 } })` drops the crisp line (engine docs `guides/custom-passes`, a soft outline glow). A chain of passes after the scene color or the mask names that image as the `input` of every pass in the chain. A pass with no input runs before the camera's passes, so a chain that starts from the mask then reports a cycle (E1504).

## 7. Tone curves

`post.set({ toneMapping: wgsl })` takes a custom tone curve: WGSL that declares `fn toneCurve(color: vec3f) -> vec3f`. It gets the exposed linear color after bloom. The engine clamps the result to 0 to 1, then encodes sRGB, grades and dithers. A tone curve takes no uniforms, so write settings as constants. `post.set({ toneMapping: 'aces' })` returns to a built-in curve.

`@null3d/three-compat` gives three.js's two curves as `reinhard` and `cineon`, so a port of `ReinhardToneMapping` or `CineonToneMapping` needs no WGSL:

```ts
import { cineon, reinhard } from '@null3d/three-compat';

post.set({ toneMapping: reinhard, exposure: 1.5 });   // toneMappingExposure = 1.5
```

A custom curve still needs its WGSL. three.js's curves multiply by `toneMappingExposure` first. Leave that out, and copy the exposure to `exposure`, as null3D's color arrives exposed. The add-on's two curves show the shape:

```ts
// The formula of ReinhardToneMapping.
const reinhardWgsl = /* wgsl */ `
  fn toneCurve(color: vec3f) -> vec3f {
    return color / (vec3f(1.0) + color);
  }`;

// The formula of CineonToneMapping.
const cineonWgsl = /* wgsl */ `
  fn toneCurve(color: vec3f) -> vec3f {
    let c = max(vec3f(0.0), color - vec3f(0.004));
    return pow((c * (6.2 * c + vec3f(0.5))) / (c * (6.2 * c + vec3f(1.7)) + vec3f(0.06)), vec3f(2.2));
  }`;
```

For `CustomToneMapping`, copy the body of the app's patched `CustomToneMapping` GLSL function into `toneCurve`, translated to WGSL.

## 8. Traps

- Double gamma: a leftover gamma or sRGB pass washes the image out. Delete them all.
- Background: null3D tone maps the background color with the scene, as three.js's WebGPURenderer does. WebGLRenderer does not, so with `'aces'` or `'agx'` a dark background comes out darker. Where the exact color matters, use `toneMapping: 'none'` or a transparent canvas over a CSS background.
- Tone mapping twice: `renderer.toneMapping` and a tone-mapping pass in the same three.js app means the original was tone-mapped twice. Decide with the user which look to keep. null3D tone-maps once.
- Order: three.js lets you tone-map before bloom. null3D always blooms in HDR before tone mapping, as `UnrealBloomPass` before `OutputPass` does. An original that tone-mapped first looks weaker; raise `intensity` to match.
- Threshold: null3D's default threshold is 0, so all light glows a little, and its default intensity is low. A port always sets `threshold` from the source, which defaults to 1 in `UnrealBloomPass` and 0.9 in pmndrs `BloomEffect`. The threshold is in color before the exposure, as in three.js, at any exposure.
- Bloom's size: the quality setting `bloomSize` (64 on Low, 512 elsewhere) changes the glow's detail, not its size. Do not map `resolution` or `resolutionScale` onto it.
- HDR targets: in WebGPU's compatibility mode with MSAA, bloom, the first effect or a custom tone curve moves the engine to HDR color with FXAA. Edges there look as with FXAA (`concepts/post-processing`). On a WebGL2 device with no float targets, all three stay off, and development builds warn once.
- HDR input: effects read linear HDR color after the exposure, before bloom and the tone curve. A `ShaderPass` before `OutputPass` read the same kind of color, unexposed. One after `OutputPass` read display color from 0 to 1. Retune what assumed display color, such as thresholds, grain amounts and sRGB color math: clamp, convert with `null3d::color`'s `linear_to_srgb` and `srgb_to_linear`, or tune by eye.
- Exposure in effects: with an exposure other than 1, scale a ported effect's thresholds by the exposure.
- Effect order: effects run before bloom. A three.js pass after `UnrealBloomPass` now runs before it, so bloom spreads its result.
- Debug views turn effects and the custom tone curve off.
- Ambient occlusion: `GTAOPass` darkens the whole image, and null3D only the ambient light. A sunlit corner keeps its sunlight, so the port looks lighter where direct light falls. null3D treats each depth sample as a slab as deep as `thickness`, 0.1 by default, so thin objects cast less shade on the walls behind them than in three.js. On the Low and Medium presets `aoScale` is 0, so it draws nothing there until the sketch sets the scale.
- Pixel ratio: many three.js composers render at the full device pixel ratio. Compare at a fixed pixel ratio.
