---
id: concepts/color-management
title: Color management
summary: "Linear working space; sRGB hex colors and linear arrays; texture color spaces; HDR color; exposure and tone mapping; transparent canvases."
---

# Color management

null3D works in linear color. A color that you give as a hex string or a number is sRGB, the way CSS writes colors. The engine converts it to linear once, when the call receives it. A color that you give as three numbers is linear already.

<details>
<summary>Technical details: Color management at a glance</summary>

```mermaid
flowchart LR
    hex["'#4a8cff' or 0x4a8cff<br/>sRGB"] --> linear
    arr["[0.07, 0.26, 1]<br/>linear"] --> linear
    maps["Color maps:<br/>sRGB textures"] -->|"decoded as the GPU samples them"| linear
    data["Data maps:<br/>linear textures"] -->|"read as they are"| linear
    linear["Linear color"] --> light["Lighting"] --> scene[("HDR scene color")]
    scene --> final["Final pass: tone mapping,<br/>sRGB encoding, dithering"] --> canvas[("Canvas")]
```

</details>

Lighting adds and scales light in linear color, so a lit surface can be brighter than white. The scene therefore draws into a high dynamic range (HDR) target. Where the device cannot draw a float target in the anti-aliasing mode, the scene takes an 8-bit path. Each shader then tone maps its own color ([The 8-bit path](#the-8-bit-path)).

Each light and each color of the scene comes in scaled by the exposure. At the end of each frame, a tone mapping curve maps it into the display's range. The final pass then encodes it as sRGB for the canvas.

## Colors in the API

Every call that takes a color takes one of three forms:

| Form | Example | Color space |
| --- | --- | --- |
| Hex string | `'#4a8cff'` or `'#48f'` | sRGB |
| Number | `0x4a8cff` | sRGB |
| Three numbers | `[0.07, 0.26, 1]` | Linear |

```ts
const blue = materials.standard({ color: '#4a8cff' });
const same = materials.standard({ color: [0.07, 0.26, 1] }); // the same color, as linear values
scene.createDirectionalLight({ color: '#fff4e0', intensity: 3 });
```

Three numbers are linear. The color helpers give linear numbers too: `color.fromSrgb` converts sRGB components, and `color.fromHsl` reads a hue, a saturation and a lightness as linear RGB ([Math helpers](../api/math.md#colors)). A light's intensity multiplies its linear color. The [`color.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/color.ts) module reads a color's form, and [`math/color.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/math/color.ts) holds the helpers.

### The range of a color

Each of the three numbers has a range, which depends on what the color is for:

| The color | Range | To make it brighter |
| --- | --- | --- |
| What a surface reflects, such as a lit material's `color` or `sheenColor` | 0 to 1 | Light the surface more |
| A material's `specularColor` | 0 to the largest 32-bit float | Give numbers above 1, as glTF allows |
| A light's color | 0 to 1 | Raise the light's `intensity` |
| Light itself, as the next list names | 0 to 65504 | Give numbers above 1 |

These colors are light itself:

- The fog's color and the background color.
- The `color` of an unlit material, of sprites, of points and of lines that are not `lit`.
- A material's `emissive` color.
- The `clearColor` of a pass.

```ts
scene.setFog({ color: [0.5, 1, 1.6], density: 0.02 }); // blue light, brighter than white has in blue
const sign = materials.unlit({ color: [4, 0.6, 0.2] });
```

A hex color reaches 1 at most, so a brighter color takes three numbers. The exposure scales these colors and the tone curve maps them, as with every light in the scene. [Bloom](../api/post.md) glows around what is bright enough.

A material that glows has two ways to be bright: an `emissive` color above 1, or an `emissiveIntensity` above 1. Both draw the same. Give the hue in `emissive`, from 0 to 1, and the strength in `emissiveIntensity`, as glTF files and three.js do. A color above 1 suits light that code works out as one value, such as a color that an unlit material or the fog shares.

A color outside its range, or in any other form, throws [E1204](../errors/E1204.md), whose message gives the range.

A `vec3f` [uniform](../shaders/surface-functions.md#uniforms) of a custom material or [effect](../guides/custom-passes.md) is not a color input. It takes a hex color, which converts to linear, or three numbers of any finite value. Its shader decides what they mean, so the exposure does not scale them.

## Texture color spaces

A texture stores its image in one of two ways:

| Kind | Examples | How the GPU reads it |
| --- | --- | --- |
| Color | Base color, emissive color | The texture has an sRGB format, so the GPU decodes each texel to linear values as it samples it. Filtering and mip levels average in linear color too. |
| Data | Normals, roughness, metalness, occlusion | The texture has a linear format, so the GPU reads each texel as it is. |

The `colorSpace` option of the texture calls chooses: `'srgb'`, the default for images, or `'linear'`, the default for data. A data map stored as a color map comes out wrong: its values shrink toward 0. A color map stored as data comes out too bright and washed out. [Textures](../api/textures.md) covers how the engine keeps textures on the GPU.

## HDR color and the final pass

A strong light can make a surface many times brighter than white. The scene keeps those values in a float target, the scene color:

- `rgba16float` on WebGPU. Where the device can draw into `rg11b10ufloat` and the canvas is opaque, the scene color takes that format instead, which needs half the memory.
- `RGBA16F` on WebGL2, where the device can draw float targets in the anti-aliasing mode.

The packed small float format's steps are coarser than a 16-bit float's. Some GPUs write them by rounding toward zero, and others round to nearest.

The scene shaders therefore dither each write into it: one step of the format's dither, with the half step that truncation removes. The final pass's dither comes after that quantization, so it cannot hide the steps alone. A ramp across the screen keeps its mean level, and its steps draw as dither rather than as bands.

The final pass reads each pixel of the scene color, and runs these steps in order:

1. Multiply the color by the adapted exposure, when automatic exposure is on.
2. In the FXAA mode, smooth the edges.
3. Add the custom effects that fold into the pass.
4. Bring dark and bright places closer together, when [local exposure](post-processing.md#local-exposure) is on.
5. Add bloom's glow.
6. Darken the edges by the vignette, when the sketch sets one.
7. Apply the tone mapping.
8. Encode as sRGB.
9. Sharpen, or scale the image up from a lower render scale.
10. Draw the outline's line.
11. Apply any color grading table.
12. Add the dither, so smooth gradients show no bands.

The canvas is 8-bit sRGB, unless the page asks for [light brighter than white](#light-brighter-than-white). The engine has no Display P3 output.

The final pass is one triangle over the canvas, with no scene work in it. Below the whole canvas's render scale it runs in two steps, while the render scale can drop ([The post-processing chain](post-processing.md#below-the-whole-canvass-render-scale)). The [`final_pass.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/final_pass.rs) module records it, and [`final.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/final.wgsl) holds its steps.

### Light brighter than white

An HDR screen can show a lamp, a glint or the sun brighter than its white. Ask for it when the engine starts:

```ts
const engine = await createEngine({ canvas, sketch, hdrDisplay: true });
```

Light up to white draws as on every other screen, so the page designs one picture. From white on, the final pass gives the light a gain after the tone curve. The gain starts at 1 and reaches its whole at 16 times white. `hdrDisplay: { brightest: 6 }` sets how bright the brightest light shows, as a multiple of the screen's white. The default is 4. The browser stops at what the screen shows.

Grading and color tables keep working. They cover the colors up to white, so the pass grades a brighter color at its brightest shade in that range, then gives it its brightness back.

The canvas then holds 16-bit floats, which take twice the memory of 8 bits. The engine takes that canvas only where all of these hold:

- The GPU path is WebGPU. No browser gives a WebGL2 canvas such light, and compatibility mode does not take it.
- The scene draws HDR color.
- The browser's canvas shows light above white.
- The page starts on an HDR screen.

Elsewhere the page draws its usual picture, and the option costs nothing. `engine.capabilities.hdrDisplay` says which it is. The engine looks at the screen once, as it starts. A page that moves to another screen keeps its canvas, and the browser clips the light that the new screen cannot show.

A capture holds 8 bits, so `engine.capture()` dims that light to white and keeps its hue. To see the canvas on a computer without an HDR screen, add `?hdr-display=on` to the address of a development build.

### The 8-bit path

Some devices cannot draw a float target in the anti-aliasing mode. These are WebGPU in compatibility mode with MSAA, and WebGL2 devices whose float targets fail the engine's test. There, each shader applies the tone mapping itself, and writes into an 8-bit target. With MSAA that target can resolve straight into the canvas, with no final pass. That holds while the render scale cannot drop below 1 and no effect needs the final pass. These effects need it:

- color grading
- sharpening
- outlines
- transmission
- screen-space reflections
- bounce light
- soft particles
- a material that reads the scene's depth
- the moment transparency layer
- a full-screen pass that reads the scene color

The scene's shaders apply the vignette themselves there. On phones and tablets the render scale can drop below 1 by default, so there the final pass usually runs. With FXAA or no anti-aliasing, the final pass reads the target and keeps its colors.

Effects that need HDR color, such as bloom, move compatibility mode to HDR color with FXAA when a sketch turns them on. They move a WebGL2 device too, where only MSAA kept it on the 8-bit path. Where no float target draws at all, they stay off. [The post-processing chain](post-processing.md#effects-on-devices-without-hdr-color) explains both.

`engine.capabilities.hdr` says which path the engine started on. Both paths show the same colors, and differ only at the edges of objects. With MSAA, the 8-bit path averages the samples of an edge after tone mapping, and the HDR path before it. The [`limits.ts`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/limits.ts) module decides which devices take the 8-bit path. [GPU tiers and backends](backends.md#color-and-anti-aliasing-on-each-tier) lists the path of each tier and anti-aliasing mode.

### Materials that keep their display color

A material with `toneMapped: false` keeps its color as the display shows it. Use it for a panel, a sign or another object whose colors are set for the screen, such as a heads-up display in the world. For a menu or a score over the whole picture, use an [overlay](../api/overlays.md), which keeps the colors of blended text too.

![Two rows of the same seven bright colors: the top row keeps its display color, the bottom row takes the tone curve.](../images/concepts/color-management/tone-mapped.webp)

toneMapped: false on the top row.

The 8-bit path honors it in each material's own shader. The HDR path honors it in its final pass, for surfaces that do not blend. A blended surface still takes the tone curve on the HDR path. If it needs the exact color, use the 8-bit path with `createEngine({ hdr: false })` ([The post-processing chain](post-processing.md) explains what else that path changes). On the HDR path, keep the flag to the objects that need it.

<details>
<summary>Technical details: how each path keeps the display color</summary>

On the 8-bit path the shader encodes the color without the curve. The HDR path's final pass reads a mask of the marked surfaces and skips the curve there. A blended pixel mixes two surfaces, so the mask cannot say which one owns it.

The [`tone_mask.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/tone_mask.rs) module draws the mask. The mask is a pass that draws each marked object again, with its own pipelines.

</details>

The vignette and the sRGB encoding still apply to such a material. The exposure scales its colors before them, as it scales every other color.

[The tone mapping opt-out demo](https://github.com/null3d-engine/null3d/tree/main/examples/tone-mapped) draws the same seven bright colors twice, with the flag and without, on the 8-bit path.

## Exposure and tone mapping

Set both from the sketch with [`post.set`](../api/post.md):

```ts
export default defineSketch(({ post }) => {
  post.set({ toneMapping: 'neutral', exposure: 1.5 });
  return {};
});
```

| `toneMapping` | Look |
| --- | --- |
| `'agx-punchy'` (the default) | AgX with Filament's punchy look: more contrast and more color, with AgX's hues. |
| `'agx'` | Softer contrast. Bright colors fade toward white and keep their hue. |
| `'aces'` | Strong contrast, and the color is scaled by 1 / 0.6 first. Bright saturated colors change hue on their way to white: red turns orange, then yellow, and blue turns purple. |
| `'neutral'` | Base colors keep their values until they near white. Khronos made it for product images. |
| `'none'` | The exposed color, clipped at white. A bright color loses detail once a channel reaches white. |

Punchy AgX suits most scenes: bright lights and colors keep their hue, and the picture keeps its contrast. Plain AgX looks flatter. For a product view, where a material's color must show as its maker gave it, use `'neutral'`, as model-viewer does. The curves are in [`tonemap.wgsl`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/tonemap.wgsl).

The exposure multiplies the scene's color before the tone mapping. An exposure of 2 is one stop brighter, and 0.5 is one stop darker. The engine applies it to each light and each color as they enter the scene. That gives the same picture as scaling the finished color, and keeps scenes in real units inside the range of the HDR target. [Lighting](lighting.md#units-and-exposure) explains it.

![The same tiles of rising brightness under the agx-punchy, agx, aces, neutral and none tone curves.](../images/concepts/color-management/tone-curves.webp)

Under none the bright tiles clip to flat white; the other curves roll off toward white.

Automatic exposure adapts the picture to the scene's brightness over time, as an eye does. The scene still draws at the exposure that `exposure` and `ev100` set. A meter on the GPU then reads each frame, and the final pass multiplies the HDR color by the adapted exposure before the tone mapping. [The post-processing chain](post-processing.md#automatic-exposure) explains the meter. The [automatic exposure demo](https://github.com/null3d-engine/null3d/tree/main/examples/auto-exposure) walks from a sunny courtyard into a dark hall, so the eye opens and closes.

## The background

The background color and a [background texture](../api/environment.md#the-background) are part of the scene. Exposure and tone mapping change them as they change the objects, so the curves, for example, make dark colors a little darker. To show either one with its own colors, use `toneMapping: 'none'` at an exposure of 1. A transparent canvas over a CSS background gives an exact page color behind the scene instead.

## Transparent canvases

`createEngine({ transparent: true })` makes a see-through canvas. The page shows through wherever no object draws, until the sketch calls `scene.setBackground`. The canvas holds premultiplied alpha, the form that browsers composite, so a partly covered edge pixel keeps its color scaled by its coverage. The [depth-only holdout demo](https://github.com/null3d-engine/null3d/tree/main/examples/depth-only) starts on a see-through canvas over a page backdrop.

## Related pages

- [Post-processing API](../api/post.md): `post.set` and each setting.
- [Page API: createEngine](../api/engine.md): the `transparent` and `hdrDisplay` options, and `engine.capabilities`.
- [The render graph](render-graph.md): the final pass, and the resolve pass that takes its place on the 8-bit path.
- [GPU tiers and backends](backends.md): which devices draw HDR color.
- [Math helpers](../api/math.md#colors): the color helpers, which give linear RGB.
- [Textures](../api/textures.md): how the engine keeps textures on the GPU.
- [three.js to null3D mapping](../porting/threejs-mapping.md): tone mapping, color output and background entries.
