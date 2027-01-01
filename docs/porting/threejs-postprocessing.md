---
id: porting/threejs-postprocessing
title: Porting post-processing
summary: "EffectComposer passes and pmndrs effects to post.set settings; ShaderPass to post.addEffect; three.js tone mappings to custom tone curves."
---

# Porting post-processing

three.js builds post-processing from passes in an `EffectComposer`. null3D has the chain built in. A port turns most passes into settings of `post.set`, and each custom `ShaderPass` into a custom effect with `post.addEffect`.

<details>
<summary>Technical details: Porting post-processing at a glance</summary>

```mermaid
flowchart LR
    scene["Scene passes:<br/>linear HDR color,<br/>after the exposure"] --> effects["Custom effects:<br/>lowest order first,<br/>joined into few passes"]
    effects --> bloom["Bloom"]
    bloom --> final["Final pass: vignette,<br/>tone curve, FXAA, sRGB,<br/>outlines, color grading,<br/>sharpening, dithering"]
    effects --> final
    final --> canvas["Canvas"]
```

</details>

## Delete the composer

Delete `EffectComposer`, `RenderPass`, `OutputPass`, `GammaCorrectionShader` and the call to `composer.render()`. Delete `composer.setSize` and `composer.setPixelRatio` too: the engine follows the canvas. Then move each pass's numbers into `post.set` in the sketch.

null3D's default tone curve is `'agx-punchy'`, AgX with more contrast and color. three.js has no tone mapping by default. So a port of a scene without tone mapping sets `toneMapping: 'none'`. Otherwise the port looks darker and more saturated than the original.

A three.js chain with ACES tone mapping and a vignette:

```js
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.2;
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const vignette = new ShaderPass(VignetteShader);
vignette.uniforms.offset.value = 1;
vignette.uniforms.darkness.value = 1.2;
composer.addPass(vignette);
composer.addPass(new OutputPass());
```

Close to the same look in null3D. The vignette's `offset` becomes `size`, and its `darkness` becomes `intensity`:

```ts
post.set({ toneMapping: 'aces', exposure: 1.2, vignette: { size: 1, intensity: 1.2 } });
```

## Passes that become settings

| three.js | null3D | Notes |
| --- | --- | --- |
| `RenderPass`, `OutputPass` | Nothing | The scene pass and the final pass are built in. |
| `GammaCorrectionShader`, `SRGBShader` | Delete | The final pass encodes sRGB once. Keeping the pass applies it twice. |
| `renderer.toneMapping`, `toneMappingExposure` | `toneMapping`, `exposure` | `'aces'`, `'agx'`, `'neutral'` and `'none'` use three.js's formulas. `'agx-punchy'`, the default, is AgX with more contrast and color, and three.js has no match for it. `ReinhardToneMapping` and `CineonToneMapping` become the `reinhard` and `cineon` curves of `@null3d/three-compat`. Other curves become a [custom tone curve](#port-a-tone-mapping). |
| `AdaptiveToneMappingPass` | `autoExposure: { metering: 'mean', speedUp, speedDown, compensation }`, and a custom tone curve for its Reinhard curve | `adaptationRate` becomes about `speedUp` and `speedDown`. `middleGrey` becomes `compensation`, `log2(middleGrey / 0.18)` stops. |
| `UnrealBloomPass` | `bloom` with `blend: 'add'` and `knee: 0.01` | Keep the threshold. The intensity is about 8.8 times `strength`, and `radius` becomes the `weights`. |
| `GTAOPass` | `ao` | The settings keep their names. `distanceFallOff` becomes `distanceFalloff`, and `blendIntensity` becomes `intensity`. null3D's search is its own: each depth sample stands for a slab as deep as `thickness`, 0.1 by default, so a thin object does not shade the wall far behind it. Start from the defaults, and tune `thickness` with `radius` and `scale` by eye. |
| `SSAOPass`, `SAOPass`, N8AO | `ao` | Their settings mean other things. Start from the defaults and tune `radius`, `thickness` and `scale` by eye. |
| `SSRPass`, the WebGPU `ssr()` node | `ssr` | `maxDistance` and `thickness` keep their names, and `opacity` becomes `intensity`. Smooth materials reflect, so `selects` and `blur` have no setting. The reflections take the place of the environment's, so give the scene one. `resolutionScale` becomes the quality setting `ssrScale`. |
| `ReflectorForSSRPass` | A reflection pass | A flat floor mirrors through a reflection pass, which wins over `ssr` on its plane. |
| `OutlinePass` | `outline` and `mesh.setOutlined(true)`, or the `@null3d/three-compat` outline | For the crisp line, `visibleEdgeColor` becomes `color`, `hiddenEdgeColor` becomes `hiddenColor`, and `width` is about twice `edgeThickness`. For the soft edge, the glow and the pulse, call `createOutlinePass(ctx, { color, hiddenColor, strength, thickness, glow, pulsePeriod })` from `@null3d/three-compat` ([outline.ts](https://github.com/null3d-engine/null3d/blob/main/packages/three-compat/src/outline.ts)). `edgeStrength`, `edgeThickness` and `edgeGlow` keep their values as `strength`, `thickness` and `glow`, and `pulsePeriod` keeps its name. The visible and hidden colors become `color` and `hiddenColor`. |
| `LUTPass` | `lut: await assets.loadLut(url)`, `lutIntensity` | Load the same `.cube` or `.3dl` file. A `Data3DTexture` that code fills becomes `await assets.lutFromData({ size, data })`, with floats from 0 to 1 in the same order. |
| `ShaderPass(VignetteShader)` | `vignette: { size: offset, intensity: darkness }` under ACES; under AgX, `vignette: { size: offset, intensity: Math.min(darkness, 1), falloff: 3 }` | null3D darkens HDR color before the tone curve, so bright corners darken instead of turning gray. Under ACES the default falloff gives a close match. With a `darkness` below 1, three.js also lifts dark corners toward a gray, and null3D does not. |
| `FXAAPass`, `ShaderPass(FXAAShader)` | `createEngine({ antialias: 'fxaa' })` on the page | FXAA runs in the final pass. |
| `SMAAPass`, `SSAARenderPass`, `TAARenderPass` | `createEngine({ antialias: 'msaa' })`, which Ultra uses by itself, and `post.set({ taa })` for a moving view | null3D has no SMAA over the whole image and no SSAA. A view that holds still blends jittered frames by itself, so TAARenderPass and SSAARenderPass on a still camera need no pass. A moving view takes the opt-in temporal anti-aliasing. Bloom, outlines, automatic exposure, custom effects and sharpening stop the still blend ([Still-camera accumulation](../concepts/post-processing.md#still-camera-accumulation)). |
| `SharpenNode`, the `sharpen()` node | `sharpen` | Both sharpen display color with FSR 1's RCAS in the final pass, so the port needs no render target and no pass of its own. three.js scales the sharpening by `2^-sharpness`, where 0 sharpens the most and 2 does nothing. Set `sharpen` to that factor, so three.js's default of 0.2 is `sharpen: 0.87`. null3D damps the sharpening where the ring around a pixel is noise, which three.js does only with `denoise: true`. |
| `BokehPass` | `dof: { focusDistance: focus, aperture, maxBlur }` and `camera.setFocalLength(mm)` | `focus` becomes `focusDistance`. null3D's `aperture` is an f-number of a camera's lens, so pick one by eye, such as 2.8, with the camera's focal length. `maxblur` is a share of the canvas's width, and `maxBlur` of its height: multiply by the aspect ratio. null3D blurs the near and far fields apart, so sharp objects spread no halo. |
| `FilmPass`, `GlitchPass`, `HalftonePass`, `DotScreenPass`, `RenderPixelatedPass` | A custom effect for each | Port each shader as a `ShaderPass`. |
| `AfterimagePass` | No port | It blends in the frame before, which an effect cannot read. |

pmndrs postprocessing maps the same way:

| pmndrs | null3D |
| --- | --- |
| `EffectComposer`, `RenderPass`, `EffectPass` | Nothing |
| `BloomEffect` | `bloom` with `blend: 'screen'`. `luminanceThreshold` becomes `threshold`, and `luminanceSmoothing` becomes `knee`. |
| `ToneMappingEffect` | `toneMapping` |
| `ToneMappingEffect` with `REINHARD2_ADAPTIVE`, `AdaptiveLuminancePass` | `autoExposure`, as for `AdaptiveToneMappingPass`. null3D weights the center of the screen, so its exposure differs a little. |
| `GodRaysEffect` | `scene.setFog({ color, density, heightFalloff, volumetric: { intensity, anisotropy } })`: the scene's fog, lit by the sun and the lamps through their shadows. Set a low density where the scene had no fog. It draws where the quality setting `fogSlices` is above 0. |
| `SSAOEffect`, N8AO | `ao`, tuned by eye |
| `OutlineEffect` | `outline`. `xRay: false` becomes `hiddenColor: false`. |
| `LUT3DEffect` | `lut` |
| `VignetteEffect` | As `VignetteShader` for the `ESKIL` technique; for the default technique, tune `intensity` and `size` by eye |
| `ChromaticAberrationEffect`, `NoiseEffect`, `ScanlineEffect`, `PixelationEffect` | A custom effect for each |
| `DepthOfFieldEffect` | `dof`. `worldFocusDistance` becomes `focusDistance`, and `bokehScale` becomes `maxBlur`, tuned by eye with `aperture`. A `target` to focus on becomes `focusPoint`. |

Bloom's glow covers a share of the screen, and three.js's glow covers a number of pixels. So a bloom mapping matches at one canvas size. null3D's bloom also [holds back a small light far past white](../api/post.md#bloom), so such a light glows less than in three.js. [The three.js to null3D mapping](threejs-mapping.md#post-processing) gives the details for bloom, ambient occlusion and outlines. The [post effects demo](https://github.com/null3d-engine/null3d/tree/main/examples/post-effects) shows bloom, ambient occlusion, an outline, depth of field, a vignette, sharpening and a lens grade.

## Port a ShaderPass to a custom effect

A custom effect is WGSL that declares `fn effect(input: EffectInput) -> vec4f` ([effect.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/effect.wgsl)). The engine calls it once for each pixel, in a full-screen pass. Port a `ShaderPass` in these steps:

1. Read the fragment shader. List its uniforms, its textures and its depth reads.
2. Write the WGSL `effect` function. The table below maps three.js's names.
3. Declare the uniforms as `struct Uniforms { ... }`. The function reads them as `uniforms.name`.
4. Pass the WGSL and the first uniform values to `post.addEffect`. Keep the `Effect` that it returns.
5. Change uniforms with `post.setEffectUniform`. It allocates nothing, so you can call it every frame.
6. Give each effect an `order` when the chain holds more than one. Effects run from the lowest order to the highest.
7. Compare images of the port and the original, one effect at a time.

The WGSL must be a template literal right after a `/* wgsl */` comment, or a `.wgsl` file that you import. The null3D Vite plugin compiles it while it builds the project. Plain text throws [E1215](../errors/E1215.md).

| three.js `ShaderPass` | null3D effect |
| --- | --- |
| `gl_FragColor = color;` | `return color;` |
| `texture2D(tDiffuse, vUv)` | `input.color`, the color under the pixel |
| `texture2D(tDiffuse, uv)` at another place | `effectColor(uv)`, a filtered read that clamps at the edges |
| `texelFetch(tDiffuse, ivec2(gl_FragCoord.xy), 0)` | `effectPixel(vec2i(input.pixel))`, an exact texel |
| `vUv` | `input.uv`, which is (0, 0) at the top left |
| `vUv.y` | `1.0 - input.uv.y` |
| `gl_FragCoord.xy` | `input.pixel`, counted from the top left |
| A `resolution` uniform | `input.size`, the render size in pixels |
| A `time` uniform | `input.time`, the sketch time in seconds |
| A depth texture read | `effectDepth(uv)`: 1 at the near plane and 0 at the far plane |
| `perspectiveDepthToViewZ(depth, near, far)` | `effectViewPosition(uv).z`, negative in front of the camera |
| `-viewZ` | `effectDistance(uv)`, in world units |
| `uniforms: { amount: { value: 0.5 } }` | `amount: f32` in `struct Uniforms`, and `uniforms: { amount: 0.5 }` |
| `pass.uniforms.amount.value = x` | `post.setEffectUniform(effect, 'amount', x)` |
| `pass.enabled = false` | `post.removeEffect(effect)`, and `post.addEffect` to bring it back |
| A `sampler2D` uniform, such as a noise texture | `var noise: texture_2d<f32>;` and the effect's `textures` option, read with `textureSampleLevel(noise, noiseSampler, uv, 0.0)` |
| A render target's `texture` from an earlier pass | A pass's texture from `textures.fromPass(pass)` in `textures`, read at `effectPassUv(uv)` |

Uniforms are `f32`, `i32`, `u32`, `vec2f`, `vec3f` or `vec4f`, in 32 floats less one for each texture in the `textures` option. Each `vec3f` and `vec4f` starts a new group of four floats. A `vec3f` also takes a color string, which the engine converts from sRGB to linear. A uniform name that the WGSL does not declare fails the TypeScript check, and throws [E1216](../errors/E1216.md) when the sketch runs. [Porting shaders](threejs-shaders.md) maps the rest of GLSL to WGSL.

### Example: RGBShiftShader

three.js's `RGBShiftShader` moves the red and blue channels apart:

```glsl
uniform sampler2D tDiffuse;
uniform float amount;
uniform float angle;
varying vec2 vUv;

void main() {
  vec2 offset = amount * vec2(cos(angle), sin(angle));
  vec4 cr = texture2D(tDiffuse, vUv + offset);
  vec4 cga = texture2D(tDiffuse, vUv);
  vec4 cb = texture2D(tDiffuse, vUv - offset);
  gl_FragColor = vec4(cr.r, cga.g, cb.b, cga.a);
}
```

The app adds it with `new ShaderPass(RGBShiftShader)` and sets `amount` to 0.0015. The port in the sketch:

```ts
const rgbShift = post.addEffect({
  wgsl: /* wgsl */ `
    struct Uniforms { amount: f32, angle: f32 }

    fn effect(input: EffectInput) -> vec4f {
      // The y axis of the image points down, so the offset's y changes sign.
      let offset = uniforms.amount * vec2f(cos(uniforms.angle), -sin(uniforms.angle));
      let red = effectColor(input.uv + offset).r;
      let blue = effectColor(input.uv - offset).b;
      return vec4f(red, input.color.g, blue, input.color.a);
    }`,
  uniforms: { amount: 0.0015, angle: 0 },
});
```

To turn the shift during play, change the angle in `onUpdate`:

```ts
post.setEffectUniform(rgbShift, 'angle', time.now);
```

### Example: fog from the depth

An effect that calls a depth helper reads the scene's depth, on every GPU path. This one fades each pixel toward a fog color by its distance from the camera:

```ts
post.addEffect({
  wgsl: /* wgsl */ `
    struct Uniforms { color: vec3f, density: f32 }

    fn effect(input: EffectInput) -> vec4f {
      let fade = 1.0 - exp(-effectDistance(input.uv) * uniforms.density);
      return vec4f(mix(input.color.rgb, uniforms.color * input.color.a, fade), input.color.a);
    }`,
  uniforms: { color: '#b0c4d8', density: 0.04 },
});
```

## Port a chain with render targets of its own

Some composers render into targets of their own: a blur at half size that a later pass adds back, or `OutlinePass`'s glow. Each `ShaderPass` that writes such a target becomes a full-screen pass, `render.addPass({ kind: 'fullscreen', wgsl, writes, scale })`. Its WGSL is an effect's. The pass that adds the result back becomes a custom effect that reads the pass's texture through `textures`.

- `scale: 0.5` or `0.25` takes the share of the canvas that three.js's half and quarter targets take. `size: [w, h]` takes a fixed size.
- `input: 'sceneColor'` makes the scene's color the pass's input image, as `tDiffuse` holds it. `input: 'outlineMask'` reads the outline's mask, which `OutlinePass` draws first.
- `input.uv` belongs to the pass's own texture. `effectInputSize()` gives the input image's size, for steps of one input pixel.
- A pass reads another pass's texture through `textures`, so passes chain: a horizontal blur, then a vertical one.

[Custom passes](../guides/custom-passes.md#a-soft-outline-glow) ports `OutlinePass`'s soft glow this way.

## Port a tone mapping

`ReinhardToneMapping` and `CineonToneMapping` come from `@null3d/three-compat` ([tone.ts](https://github.com/null3d-engine/null3d/blob/main/packages/three-compat/src/tone.ts)), with three.js's formulas:

```ts
import { cineon, reinhard } from '@null3d/three-compat';

post.set({ toneMapping: reinhard, exposure: 1.5 });
// A scene that sets renderer.toneMapping = THREE.CineonToneMapping:
post.set({ toneMapping: cineon });
```

For any other curve, `post.set` takes the WGSL of a custom tone curve in place of a curve's name. The WGSL declares `fn toneCurve(color: vec3f) -> vec3f`. The engine calls it with the exposed linear color of each pixel, after bloom. It clamps the result to 0 to 1, then encodes sRGB, grades and dithers as usual. The vignette has darkened the color already. A tone curve takes no uniforms.

three.js's tone mapping functions multiply the color by `toneMappingExposure` first. null3D's color arrives exposed, so leave that step out and copy the exposure. A port that writes its own curve uses this shape, which is the add-on's Reinhard formula:

```ts
const reinhardWgsl = /* wgsl */ `
  fn toneCurve(color: vec3f) -> vec3f {
    return color / (vec3f(1.0) + color);
  }`;

post.set({ toneMapping: reinhardWgsl, exposure: 1.5 });
```

Cineon's formula has the same shape:

```ts
const cineonWgsl = /* wgsl */ `
  fn toneCurve(color: vec3f) -> vec3f {
    let c = max(vec3f(0.0), color - vec3f(0.004));
    return pow((c * (6.2 * c + vec3f(0.5))) / (c * (6.2 * c + vec3f(1.7)) + vec3f(0.06)), vec3f(2.2));
  }`;

post.set({ toneMapping: cineonWgsl });
```

For `CustomToneMapping`, copy the body of the app's `CustomToneMapping` function into `toneCurve`, without the exposure step. `post.set({ toneMapping: 'aces' })` returns to a built-in curve.

## Traps

- HDR color: an effect reads linear HDR color, before the tone curve. A `ShaderPass` before `OutputPass` reads the same kind of color. A `ShaderPass` after `OutputPass` reads display color, tone mapped and from 0 to 1. Its numbers need changes.
- Display color math: thresholds, film grain and color math made for display color look different on HDR color. Clamp the color, convert it with `linear_to_srgb` and `srgb_to_linear` from `null3d::color`, or tune the numbers by eye.
- The exposure: null3D applies the exposure before the effects. three.js applies `toneMappingExposure` in `OutputPass`, after its passes. With an exposure other than 1, scale the thresholds of ported effects by it.
- The y axis: `input.uv` and `input.pixel` start at the top left. three.js's `vUv` and `gl_FragCoord` start at the bottom left. Flip the y axis wherever direction matters, such as in gradients and offsets.
- Passes: three.js runs each `ShaderPass` as a pass of its own. null3D joins an effect that reads only its own pixel into the pass of the effect before it. A chain of per-pixel looks then costs one pass, or none when it folds into the final pass. An effect that reads other pixels, such as a blur, starts a new pass.
- At most 8 effects run at once. A ninth throws [E1213](../errors/E1213.md).
- The order: effects run before bloom and the tone curve. A three.js pass that ran after `UnrealBloomPass` now runs before bloom, so bloom spreads its result.
- Alpha: `input.color` holds color multiplied by its coverage, which alpha holds. Return the alpha, and multiply any color you add by it.
- HDR targets: effects and custom tone curves need HDR color, as bloom does. In WebGPU's compatibility mode with MSAA, the first one moves the engine to HDR color with FXAA. On a WebGL2 device with no float targets, they stay off, and development builds warn once.
- Debug views: a debug view turns effects and the custom tone curve off.

## Related pages

- [Post-processing API](../api/post.md): `post.set`, `post.addEffect`, `post.setEffectUniform` and `post.removeEffect`.
- [The post-processing chain](../concepts/post-processing.md): how bloom, ambient occlusion, outlines and the final pass work, and what they cost.
- [Porting shaders](threejs-shaders.md): GLSL to WGSL.
- [Custom passes and render targets](../guides/custom-passes.md): what an effect reads, what effects cost, and custom tone curves.
- [three.js to null3D mapping](threejs-mapping.md): every three.js post-processing class and its port.
