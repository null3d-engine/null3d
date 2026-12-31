---
id: guides/custom-passes
title: Custom passes and render targets
summary: "Custom effects and tone curves in WGSL; declaring passes; reading and writing named textures; layer masks; reflections and a water recipe; full-screen passes, a soft outline glow and effects that read textures."
---

# Custom passes and render targets

A custom pass adds work of your own to the frame. The calls are in [render.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/render.ts) and [effects.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/effects.ts). This page covers six kinds:

<details>
<summary>Technical details: Custom passes and render targets at a glance</summary>

```mermaid
flowchart LR
    scene["Scene passes:<br/>linear HDR color"] --> e1["Effect 1"]
    e1 --> e2["Effect 2"]
    e2 --> bloom["Bloom"]
    e2 --> final["Final pass:<br/>tone curve, FXAA,<br/>outlines, grading"]
    bloom --> final
    depth["Scene depth"] -.-> e1
    depth -.-> e2
    final --> canvas["Canvas"]
```

</details>

| Kind | Reads | Writes | Section |
| --- | --- | --- | --- |
| Custom effect | The scene's color, and its depth if it asks | A new color for the screen | [Custom effects](#custom-effects) |
| Custom tone curve | Linear color after bloom | The final display color | [Custom tone curves](#custom-tone-curves) |
| Scene pass | The scene, from a camera of its own | A texture that materials show | [Render to a texture](#render-to-a-texture) |
| Reflection pass | The scene, mirrored across a plane | A texture that materials read | [Reflections](#reflections) |
| Full-screen pass | An effect's WGSL, and an input image | A texture of its own | [Full-screen passes](#full-screen-passes) |
| Compute pass | A compute shader | A storage texture | [Compute passes](#compute-passes) |

## Custom effects

An effect's WGSL declares one function, which the engine calls for each pixel:

```ts
const tint = /* wgsl */ `
struct Uniforms { color: vec3f, amount: f32 }

fn effect(input: EffectInput) -> vec4f {
    let tinted = mix(input.color.rgb, input.color.rgb * uniforms.color, uniforms.amount);
    return vec4f(tinted, input.color.a);
}
`;

// In the setup:
const effect = post.addEffect({ wgsl: tint, uniforms: { color: '#ffb070', amount: 0.5 } });

// Later, as often as every frame:
post.setEffectUniform(effect, 'amount', 0.8);

// To stop it:
post.removeEffect(effect);
```

The null3D Vite plugin compiles the WGSL, as it compiles custom materials ([Custom shaders](custom-shaders.md)). Write it in a template literal right after a `/* wgsl */` comment, or import it from a `.wgsl` file. The plugin stops the build at the line and column of a problem. WGSL as plain text throws [E1215](../errors/E1215.md).

The effect calls are in [effects.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/effects.ts), and their plan is in [effects.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/effects.rs).

### What an effect reads

The function takes an `EffectInput`:

| Field | Type | Meaning |
| --- | --- | --- |
| `color` | `vec4f` | The pixel's color: linear HDR color after the exposure, multiplied by its coverage, which alpha holds. |
| `uv` | `vec2f` | The pixel's place on the image, from (0, 0) at the top left to (1, 1) at the bottom right. |
| `pixel` | `vec2f` | The pixel's center in pixels, from the top left. |
| `size` | `vec2f` | The image's size in pixels, at the render scale. |
| `time` | `f32` | The sketch time in seconds. |
| `layer` | `u32` | The array layer the draw writes, from 0. An effect writes 0. |

It returns the new color in the same form: linear, and multiplied by coverage. Keep alpha as `input.color.a` unless the effect changes what covers the pixel.

The effect can also call these functions:

| Function | Returns |
| --- | --- |
| `effectColor(uv: vec2f) -> vec4f` | The image's color at `uv`, read with a linear filter. Places outside the image read its edge. |
| `effectPixel(pixel: vec2i) -> vec4f` | The color of one pixel, counted from the top left. A pixel outside the image reads the nearest one inside. |
| `effectBloom(uv: vec2f) -> vec3f` | The glow at `uv` of the bloom chain's level that the effect's `bloomLevel` names, as linear HDR color. Its width is a share of the picture's shorter side, so space several reads by such a share, not by pixels. A level that the chain does not draw reads black ([Custom effects](../api/post.md#custom-effects)). |
| `effectDepth(uv: vec2f) -> f32` | The scene's depth at `uv`: 1 at the camera's near plane, 0 at its far plane, and 0 where nothing drew. |
| `effectViewPosition(uv: vec2f) -> vec3f` | The position of the surface at `uv` in view space. Its z is negative in front of the camera. |
| `effectDistance(uv: vec2f) -> f32` | How far in front of the camera the surface at `uv` lies, in world units. |
| `effectInputSize() -> vec2f` | The image's size in pixels. In an effect it equals `input.size`; a [full-screen pass](#full-screen-passes) of another size needs it. |
| `effectPassUv(uv: vec2f) -> vec2f` | The coordinates in a render pass's texture of the image's place `uv`. A pass texture holds its bottom row first, so `v` turns around. |

An effect that calls one of the depth functions reads the scene's depth on every GPU path. An effect that calls none costs no depth read.

Effects import from the shader library as materials do, such as `#import null3d::noise::{random2}`. Do not declare `uniforms`, or a name that starts with `effect`: the engine's effect template uses them.

The engine adds WGSL after an effect or a tone curve: the uniforms' loader, the textures' bindings and the code that joins effects. An `#import` line cannot bind the name of an item that this WGSL declares or uses, such as `effect_value`, `effect_value_at`, `custom_texture_layers` or `EffectInput`. The build gives an error at the import line, and at the line of your module that declares the item. Import the item under another name with `as`, or import its module and call the item by the module's name, such as `reader::effect_value`.

The names of the parameters of the added WGSL, such as `slot` or `color`, stay free for your imports. A letter in one of its numbers does not, such as the `u` of `0u`, because an import also reads that letter as a name.

### Uniforms

Declare uniforms as `struct Uniforms`, and read them as `uniforms.name`. A custom material reads its own as `material.name`, but the other rules are the same:

- The types are `f32`, `i32`, `u32`, `vec2f`, `vec3f` and `vec4f`, in at most 32 numbers. Each `vec3f` and `vec4f` starts a group of four.
- An `f32` and each number of a `vec2f`, `vec3f` or `vec4f` take any value from about -3.4e38 to 3.4e38, the range that stays finite as a 32-bit float.
- A `vec3f` also takes a color string or a hex number, which the engine converts from sRGB to linear. The shader reads its array as it is.
- The `uniforms` option gives the first values, and a uniform without one starts at 0.
- TypeScript types the `uniforms` option and `setEffectUniform` from the struct, so a wrong name fails the type check. At run time a wrong name or value throws [E1216](../errors/E1216.md).
- `setEffectUniform` allocates nothing, so a sketch can call it every frame. Keep a vector's values in one array that the sketch changes in place, rather than a new array each frame.

### Textures

An effect can read textures, as a custom material does. Declare each as `var name: texture_2d<f32>;`, or as `var name: texture_2d_array<f32>;` for a texture array whose layers the WGSL picks, and give it with the `textures` option: a texture from a file or from data, or a pass's texture from `textures.fromPass`. The engine declares its sampler as `nameSampler`.

```ts
const vignetteFromImage = /* wgsl */ `
var mask: texture_2d<f32>;

fn effect(input: EffectInput) -> vec4f {
    let shade = textureSampleLevel(mask, maskSampler, input.uv, 0.0).r;
    return vec4f(input.color.rgb * shade, input.color.a);
}
`;

post.addEffect({ wgsl: vignetteFromImage, textures: { mask: await assets.loadTexture('/vignette.png') } });
```

- A texture samples as white until its image is on the GPU. A declared texture that the option leaves out stays white.
- An image texture's first row is at v = 0, so `input.uv` reads it upside down unless the image was decoded with `imageOrientation: 'flipY'`, as `assets.loadTexture` does. A pass's texture holds its bottom row first too: read it at `effectPassUv(input.uv)`. A reflection pass's texture on the HDR WebGPU path starts at the top row instead: read it at `input.uv`.
- Each texture takes one of the 32 uniform numbers for its layer, so with textures the uniforms have that much less room. At most 6 textures.
- An effect with textures draws in a pass of its own: it joins no other effect, and nothing folds it into the final pass.

### Order

Effects run from the lowest `order` to the highest. Effects of the same order run in the order the sketch added them. The default order is 0.

```ts
post.addEffect({ wgsl: fog, order: 1 });
post.addEffect({ wgsl: grain, order: 2 }); // runs after the fog
```

At most 8 effects run at once. A ninth throws [E1213](../errors/E1213.md).

### Example: fog by distance

This effect reads the scene's depth and fades each pixel toward a color with its distance from the camera:

```ts
const fog = /* wgsl */ `
struct Uniforms { color: vec3f, density: f32 }

fn effect(input: EffectInput) -> vec4f {
    let fade = 1.0 - exp(-effectDistance(input.uv) * uniforms.density);
    return vec4f(mix(input.color.rgb, uniforms.color * input.color.a, fade), input.color.a);
}
`;

post.addEffect({ wgsl: fog, uniforms: { color: '#b0c4d8', density: 0.04 } });
```

The background has no depth, so its distance is infinite and it takes the fog's full color. Built-in fog from `scene.setFog` costs less, because it needs no pass. Use an effect when the fog needs a rule of its own.

### Example: a color split

This effect reads the pixels beside each pixel, so it shifts red one way and blue the other:

```ts
const split = /* wgsl */ `
struct Uniforms { shift: f32 }

fn effect(input: EffectInput) -> vec4f {
    let step = vec2f(uniforms.shift / input.size.x, 0.0);
    let red = effectColor(input.uv + step).r;
    let blue = effectColor(input.uv - step).b;
    return vec4f(red, input.color.g, blue, input.color.a);
}
`;

post.addEffect({ wgsl: split, uniforms: { shift: 3 } });
```

### Example: under the water

This effect tints the view from under flat water at a height `level`. The water takes the light only along the part of each line of sight under its surface. So the banks and the sky above stay clear.

Each frame, the sketch passes the camera's position as `eye`, and its turned axes as `right`, `up` and `back`. Read the position with `camera.getPosition` and the turn with `camera.getRotation`, then turn the axes with `vec3.transformQuat`. For a camera under a parent, read `camera.getWorldPosition` and `camera.getWorldQuaternion` instead, in `onLateUpdate`. They give the origin and no turn in the setup and in the first `onUpdate`, and the frame before in each later `onUpdate`. Every parent of the camera has a scale of 1, because `effectDistance` counts in the camera's own units. `lens` is `Math.tan((camera.fov * Math.PI) / 360)`, and `near` is `camera.near`:

```ts
const underwater = post.addEffect({ wgsl: underwaterWgsl, uniforms: { near: camera.near } });
post.setEffectUniform(underwater, 'eye', eye);
post.setEffectUniform(underwater, 'right', right);
post.setEffectUniform(underwater, 'up', up);
post.setEffectUniform(underwater, 'back', back);
post.setEffectUniform(underwater, 'lens', Math.tan((camera.fov * Math.PI) / 360));
```

Three points make the effect look right:

- Decide for each pixel, from where its line of sight leaves the near plane, not from the camera's height. A camera half under the water then splits the picture at the waterline. A test of the camera's height leaves a strip along the waterline without the effect.
- Add the effect while the camera is still a little above the water, such as 0.6 m. Remove it only once the camera is higher, such as 1 m. A new effect starts to draw a few frames after `addEffect`, so the first pixel under the water already has it. The gap between the two heights keeps the effect from coming and going at one height.
- Water that waves needs the same waves in the effect, so the waterline in the effect follows the drawn surface. Put the wave function in a module that both import ([Share functions between shaders](custom-shaders.md#share-functions-between-shaders)).

For caustics on the bed, find each pixel's point in the world as `eye + line.xyz * reach`, and brighten the points under the surface with a moving pattern. A wobble of `input.uv`, read through `effectColor`, bends the view as a current does. The water's surface needs its own look from below too: [Water seen from below](../shaders/surface-functions.md#water-seen-from-below).

<details>
<summary>Technical details: the underwater effect</summary>

```ts
const underwaterWgsl = /* wgsl */ `
struct Uniforms {
    tint: vec3f,
    density: f32,
    eye: vec3f,
    level: f32,
    right: vec3f,
    lens: f32,
    up: vec3f,
    near: f32,
    back: vec3f,
}

/// The line of sight through uv as a direction in the world, and its share along the view in w.
fn sight(uv: vec2f, aspect: f32) -> vec4f {
    let v = normalize(vec3f((uv.x * 2.0 - 1.0) * uniforms.lens * aspect, (1.0 - uv.y * 2.0) * uniforms.lens, -1.0));
    return vec4f(uniforms.right * v.x + uniforms.up * v.y + uniforms.back * v.z, -v.z);
}

fn effect(input: EffectInput) -> vec4f {
    let line = sight(input.uv, input.size.x / input.size.y);
    // Where this line of sight leaves the near plane. Above the water, the pixel keeps its color.
    let start = uniforms.eye + line.xyz * (uniforms.near / line.w);
    if start.y >= uniforms.level {
        return input.color;
    }
    let reach = effectDistance(input.uv) / line.w;
    let surface = select(1e6, (uniforms.level - uniforms.eye.y) / line.y, line.y > 1e-4);
    let fade = 1.0 - exp(-min(min(reach, surface), 1e4) * uniforms.density);
    return vec4f(mix(input.color.rgb, uniforms.tint * input.color.a, fade), input.color.a);
}
`;
```

</details>

### Cost

- A full-screen pass reads and writes 8 bytes per pixel of the render size, in `rgba16float`. On a phone at full resolution each pass costs tens of megabytes of memory traffic per frame. One pass at full size costs about 0.05 ms of GPU time on a MacBook Pro, 0.1 ms on an iPad Pro with the A12X, and 0.25 to 0.31 ms on a Pixel 10.
- The engine joins effects at every render scale. An effect that reads only its own pixel joins the pass of the effect before it: the pass runs both, one after the other, for each pixel. So you need not join such effects into one function yourself.
- On browsers that cannot compile WebGL2 shaders in the background, such as Chrome on Android, only effects added before the first frame join. Effects added or reordered later draw a pass each there. Add your effects in the setup; development builds say so once in the console.
- The last pass of effects folds into the final pass only in frames at the whole canvas's scale, with bloom, depth of field, FXAA and sharpening off. While the scale can drop below the whole canvas, nothing folds, even in a frame at scale 1 ([The post-processing chain](../concepts/post-processing.md#below-the-whole-canvass-render-scale)).
- Adding or removing an effect changes the frame's passes. A new effect's pipeline builds while the last image stays on screen, as a custom material's does. The scene keeps drawing without the new effect until the pipeline is built, so it shows a few frames after `addEffect`. To show it at a set moment, add it a little before.

<details>
<summary>Technical details: how the engine joins and folds effects</summary>

- An effect that calls `effectPixel` or `effectColor` reads other pixels of the color before it. So it starts a pass of its own. The effects after it can join it. Depth reads do not stop an effect from joining.
- A joined pass needs a shader that the engine makes from the effects' WGSL. It builds in the background after the effects' own shaders. Until it is built, each effect draws a pass of its own, so no frame waits for it.
- Some browsers cannot compile WebGL2 shaders in the background, such as Chrome on the Android phones tested. A joined shader would hold up a frame while it compiles.
- Between joined effects the color keeps 32-bit precision instead of the 16 bits of a target. So the image can differ from separate passes in the last bits.
- The effects share two targets, whatever their number. They follow the render scale, so a new scale makes no new target.
- A depth read costs one texture read per call. The scene's render pass then keeps its depth in memory.

The join rule is in [frame_graph.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/frame_graph.rs), and the shader joiner is in [effect-joiner.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/gpu/effect-joiner.ts).

</details>

### Devices without HDR color

Effects need HDR color, as bloom does. In WebGPU's compatibility mode with MSAA, the first effect moves the engine to HDR color with FXAA, for the rest of its life. On a WebGL2 device whose float targets fail the engine's test, effects stay off, and development builds warn once. [The post-processing chain](../concepts/post-processing.md#effects-on-devices-without-hdr-color) explains both cases.

A debug view, such as `debug.view('normals')`, turns effects off while it draws.

## Custom tone curves

A custom tone curve replaces the built-in curves (`'agx-punchy'`, the default, and `'agx'`, `'aces'`, `'neutral'` and `'none'`). Its WGSL declares one function, and `post.set` takes it as `toneMapping`. [Custom effects and tone curves](../api/post.md#custom-effects) shows the WGSL and the call.

- The final pass calls the curve for each pixel, with its linear color after the exposure, bloom and the vignette. It clamps what the curve returns to 0 to 1. Then it encodes sRGB, paints outlines, applies the color grading table and dithers.
- A curve takes no uniforms. The exposure from `post.set` already scales its input.
- A curve needs HDR color, as effects do. On a device with no HDR target, the built-in curve stays.
- The final pass builds again with the curve, so the first frame with a new curve waits for its pipeline.

The curve runs in the final pass, in [final_pass.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/final_pass.rs), and the option is in [post.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/post.ts).

The [Creek showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/creek) sets its own WGSL tone curve in the scene's look.

## Render to a texture

A scene pass draws the scene from a camera of your own into a texture. `textures.fromPass` gives the texture to any material or sprite.

```mermaid
flowchart LR
    camera["Map camera"] --> pass["Scene pass 'minimap'"]
    pass --> texture[("texture 'minimap'")]
    texture --> screen["A screen's material"]
    screen --> main["The camera's passes"]
    main --> canvas["Canvas"]
```

The [Render graph API](../api/render.md#a-minimap) builds a minimap from a scene pass, a camera of its own and an unlit material. The pass calls are in [render.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/render.ts), and the graph that orders them is in [graph.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/graph.rs).

The pass is a declaration. No sketch code runs while it draws, and the render graph orders it before the passes that show its texture. [Render graph API](../api/render.md) lists every option. The [security camera demo](https://github.com/null3d-engine/null3d/tree/main/examples/security-camera) shows a camera's view on a monitor this way, with a camera that turns every frame.

### Layers and what a pass shows

- A pass draws the objects on its camera's layers, or on the layers of its `layers` option. Put the player's own model on a layer that a security camera does not draw, for example.
- A pass never draws an object whose material shows its own texture. A minimap's screen, inside the map camera's view, does not appear in the minimap.
- An object that shows the texture of another scene pass draws in a pass only when that pass names the texture in `reads`. The pass then runs after the other one. The same holds for a texture made from the scene, by a compute or full-screen pass that reads it.
- A texture that is ready before the scene draws needs no name. A compute or full-screen pass makes one when it reads nothing of the scene.

```ts
const hall = render.addPass({ kind: 'scene', camera: hallCamera, writes: 'hall', size: [512, 288] });
// The guard room's camera sees the monitor that shows the hall.
const guard = render.addPass({
  kind: 'scene',
  camera: guardCamera,
  writes: 'guardRoom',
  size: [512, 288],
  reads: ['hall'],
});
```

A pass reads only the textures of passes added before it, so passes cannot read each other in a loop. A pass that names its own texture in `reads` throws [E1504](../errors/E1504.md).

### Drawing less often

A pass that need not change every frame draws every few frames. `setPassEvery` gives it a cadence, and its texture keeps the last image while the pass waits:

```ts
render.setPassEvery(hall, 4);
```

`setPassEvery` compiles nothing, so a sketch may change the cadence as often as once a frame, for example when the quality preset or the frame budget moves. In a frame that the pass skips, a material that samples its texture shows the last image that it drew.

`render.setPassEnabled(pass, false)` turns a pass off, and its texture keeps its last image. Use the switch when a feature starts or stops, and the cadence to draw less often. Switching a pass on for the first time compiles the render graph. [Switching and removing passes](../api/render.md#switching-and-removing-passes) gives the full rule.

A reflection pass can also rest while no camera sees the surface that shows it. Name that surface with the pass's `shownBy` option ([Reflections out of sight](../api/render.md#reflections-out-of-sight)).

<details>
<summary>Technical details: cadence, the switch and the compiled plan</summary>

The engine compiles the render graph into a plan of GPU passes. A skipped frame neither culls nor clears the pass's target. Until a pass has been on for a frame, it is out of the plan while off, and switching it on compiles the graph. After that, its GPU passes stay in the plan while it is off: the switch only skips their recording and compiles nothing. [Render graph](../concepts/render-graph.md) explains the plan.

</details>

In [hold mode](testing.md#hold-mode) every pass draws in every frame, whatever its cadence. The engine draws only the hold's last frames, so a pass that skipped one of them would show an image that no drawn frame made: an empty mirror, for one.

### What a scene pass draws

A scene pass draws the scene's objects with their materials, the lights and the background. [What a scene pass draws](../api/render.md#what-a-scene-pass-draws) lists every light, the shadow rule and what a pass leaves out.

<details>
<summary>Technical details: the pass's own light list</summary>

A pass that sees a point or spot light keeps its own list of lights, as the camera's view does. The list takes under 1 MB of memory. A pass that sees none keeps no list.

</details>

The texture holds linear color after the exposure, and a material that shows it multiplies it by the exposure again. So at an exposure of 1 the camera gets the light that the pass saw. At another exposure, an unlit material with a `color` of 1 divided by the exposure gives that light. That `color` stops at 65504, so this works up to an EV100 of about 15.7 with `exposure` at 1 ([Lighting](../concepts/lighting.md#units-and-exposure)).

On devices that draw 8-bit color, each material tone maps its own color. In compatibility mode with MSAA, the texture holds that color turned back to linear, so the tone curve applies twice and the image looks a little lighter in the middle tones. On WebGL2 devices without float targets, the texture holds display color, which looks brighter and flatter.

## Reflections

A reflection pass draws the camera's view mirrored across a plane into a texture. Everything below the plane is clipped. A custom material reads the texture where its surface shows on the screen, so water and polished floors reflect what stands on them. [Render graph API](../api/render.md#reflection-passes) lists the options, and [Surface functions](../shaders/surface-functions.md#reflections) the WGSL side. The [water demo](https://github.com/null3d-engine/null3d/tree/main/examples/water) uses the add-on's reflection for a river and a lake.

```ts
const pass = render.addPass({ kind: 'reflection', writes: 'water', plane: { point: [0, 0, 0] } });
const water = materials.shader({ wgsl: waterWgsl, textures: { mirror: textures.fromPass(pass) } });
```

The mirrored draw is in [mirror.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/mirror.rs).

- The pass follows the active camera. The quality preset sets its size: quarter on Low, half on Medium and High, and full on Ultra ([Quality preset tables](../concepts/quality-preset-tables.md#settings-of-each-preset)).
- The surface function puts the pass's color in the surface's `reflection`. The engine's lighting then weighs it with the material's Fresnel, so water reflects little straight down and much at a low angle.
- `scale: 1` gives a sharp mirror. `every: 2` draws the reflection in every other frame, for a camera that moves slowly.
- A reflection draws the scene as a scene pass does, mirrored. [What a reflection draws](../api/render.md#what-a-reflection-draws) lists the lights and what it leaves out.

### A water recipe

For water in a scene, use [`@null3d/water`](../api/water.md): it draws a river and a lake from one shape, with the waves, the foam, the soft shore and the reflection that this recipe builds by hand. This recipe shows the pieces that the add-on builds on, for a water surface of your own.

![Boxes and a ball mirror in rippled water through a reflection pass.](../images/guides/custom-passes/reflection-water.webp)

A reflection pass read by a water material.

This surface function makes a stream. It has ripples that move, a tint that deepens with the depth, foam at the banks, and the reflection of the banks and the sky.

It needs the height of the bed under each point of the water. A terrain made in code gives it with the same function that shapes the terrain. A loaded terrain gives it with a height map texture, which the function samples instead.

- `level` is the water's height, the same as the plane's point. `clarity` sets how fast the tint deepens. A larger value makes shallow water darker.
- `ripple` sets how far the waves tilt the normal. The tilt bends the reflection and the sun's highlights.
- The foam hides the reflection where it lies, through the reflection's share in `a`.
- The water is opaque, so the bed does not show through it. The shallow tint stands in for the bed's color.
- Without a height map of the bed, a blended sheet can read the scene's depth with `sceneInputs: ['sceneDepth']` and fade its alpha near the bank for a soft shore. [Materials](../api/materials.md#the-scene-behind-a-surface) shows the WGSL.
- Waves that move the surface's vertices need `setBounds`, as [Culling](../concepts/culling.md) explains. The reflection's plane stays flat, which suits small waves.

<details>
<summary>Technical details: a water surface by hand</summary>

```ts
const waterWgsl = /* wgsl */ `
#import null3d::noise::{fbm2}
#import null3d::reflection::{rippled_reflection}

var mirror: texture_2d<f32>;

struct Uniforms {
    shallow: vec3f,
    level: f32,
    deep: vec3f,
    clarity: f32,
    foam: vec3f,
    ripple: f32,
}

/// The height of the bed under a point of the water: here a channel 1.5 m deep in its middle.
/// Use the function that shapes your terrain, or sample its height map.
fn bedHeight(p: vec2f) -> f32 {
    return -1.5 * exp(-p.x * p.x * 0.08);
}

/// The water's normal at a point: the slopes of three sine waves that cross it as time passes.
fn ripples(p: vec2f, time: f32) -> vec3f {
    let waves = array<vec4f, 3>(
        vec4f(0.8, 0.6, 3.1, 1.3),
        vec4f(-0.5, 0.9, 4.7, 1.9),
        vec4f(0.95, -0.3, 7.3, 2.6),
    );
    var slope = vec2f(0.0);
    for (var k = 0u; k < 3u; k++) {
        let along = normalize(waves[k].xy);
        let phase = dot(along, p) * waves[k].z + time * waves[k].w;
        slope += along * cos(phase) / waves[k].z;
    }
    slope *= material.ripple;
    return normalize(vec3f(-slope.x, 1.0, -slope.y));
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    s.normal = ripples(p, frame.time);
    // Shallow water shows the bed's color, and deep water its own.
    let depth = max(material.level - bedHeight(p), 0.0);
    s.baseColor = mix(material.shallow, material.deep, 1.0 - exp(-depth * material.clarity));
    // Foam where the water thins at the banks, broken up by noise that drifts.
    let edge = 1.0 - smoothstep(0.0, 0.3, depth);
    let froth = edge * smoothstep(0.1, 0.4, fbm2(p * 3.0 + frame.time * 0.4, 3u));
    s.baseColor = mix(s.baseColor, material.foam, froth);
    s.roughness = mix(s.roughness, 0.9, froth);
    // The reflection, moved by the ripples' tilt, and hidden under the foam.
    let place = rippled_reflection(
        camera.viewProjection,
        input.relativePosition,
        s.normal,
        vec3f(0.0, 1.0, 0.0),
        2.0,
    );
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, place.xy, 0.0).rgb, place.z * (1.0 - froth));
    return s;
}
`;

// In the setup:
const level = 0;
const pass = render.addPass({ kind: 'reflection', writes: 'stream', plane: { point: [0, level, 0] } });
const stream = materials.shader({
  wgsl: waterWgsl,
  roughness: 0.05,
  uniforms: {
    shallow: '#5a7a5c',
    deep: '#0b2a33',
    foam: '#e8eef0',
    level,
    clarity: 1.2,
    ripple: 0.25,
  },
  textures: { mirror: textures.fromPass(pass) },
});
const surface = scene.createMesh({ mesh: geometry.plane({ width: 8, height: 40 }), material: stream });
surface.setRotationEuler(-Math.PI / 2, 0, 0);
```

</details>

## Full-screen passes

A full-screen pass runs an effect's WGSL for each pixel of a texture of its own. Use one for a step that a texture needs before materials or effects read it: a blur at half size, the edges of a mask, a texture that the GPU paints from nothing, or a minimap with a look of its own. [Render graph API](../api/render.md#full-screen-passes) lists its options.

```ts
const posterize = /* wgsl */ `
struct Uniforms { levels: f32 }

var map: texture_2d<f32>;

fn effect(input: EffectInput) -> vec4f {
    let color = textureSampleLevel(map, mapSampler, effectPassUv(input.uv), 0.0).rgb;
    return vec4f(floor(color * uniforms.levels + 0.5) / uniforms.levels, 1.0);
}
`;

const mapCamera = scene.createOrthographicCamera({ height: 40, near: 1, far: 100, position: [0, 50, 0] });
mapCamera.setRotationEuler(-Math.PI / 2, 0, 0);
const map = render.addPass({ kind: 'scene', camera: mapCamera, writes: 'minimap', size: [256, 256] });
const comic = render.addPass({
  kind: 'fullscreen',
  wgsl: posterize,
  writes: 'comic',
  size: [256, 256],
  uniforms: { levels: 3 },
  textures: { map: textures.fromPass(map) },
});
const screen = materials.unlit({ map: textures.fromPass(comic) });
```

The engine runs the scene pass, then the full-screen pass, then the camera's passes that show the result.

### What a full-screen pass reads

- `input.uv`, `input.pixel` and `input.size` belong to the pass's own texture: `input.uv` is (0, 0) at the top left of its image, as in an effect.
- With `input: 'sceneColor'` or `input: 'outlineMask'`, `input.color`, `effectColor` and `effectPixel` read that image, and `effectInputSize()` gives its size. A pass at half size steps one pixel of its input with `1.0 / effectInputSize()`. Without an input, they read transparent black.
- The depth functions read the scene's depth, as in an effect.
- Its textures, by the `textures` option. A pass's texture holds its bottom row first, as materials sample it, so read another pass's texture at `effectPassUv(input.uv)`. A reflection pass's texture on the HDR WebGPU path starts at the top row instead: read it at `input.uv`.

### When a full-screen pass runs

A pass that reads only textures runs before the passes that read its texture, within the frame. A pass that reads the scene color, the outline mask or the depth runs after the camera's passes: the scene must be drawn first. An effect that reads its texture still sees the image of the same frame. A material that shows its texture shows the image of the frame before, as a security monitor that shows the screen would.

A pass that names no input image is placed before the camera's passes. A chain of passes that starts from the scene color or the outline mask names that image as the input of each pass in the chain, or the graph reports a cycle ([E1504](../errors/E1504.md)). The pass that names the image reads its own texture through the `textures` option as usual. A pass may name the scene color without reading it.

### A soft outline glow

The built-in outline draws a crisp line ([Outlines](../api/post.md#outlines)). A full-screen pass and an effect add a soft glow around it. The `@null3d/three-compat` add-on builds this shape with `createOutlinePass`, which takes settings for the glow, a pulse and the blur ([its API page](../api/three-compat.md)).

[Full-screen passes](../api/render.md#full-screen-passes) shows the pass and the effect that blur the outline mask and add the glow. The pass is in [fullscreen.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/fullscreen.rs).

- `width: 0` draws the outline mask without the crisp line. The mask's red channel holds each outlined object's coverage, and its green channel the parts that nothing hides, for a glow that differs behind walls. Read those two channels alone: the engine writes the blue channel for surfaces that keep their display color.
- The pass blurs at half size, which shades a quarter of the pixels and blurs further for the same reads.
- The effect adds the glow before the tone curve and bloom, on HDR color, so a bright glow also blooms.

## Compute passes

A compute pass runs a compute shader over a texture of its own, on WebGPU. Use one when the work suits a GPU's parallel threads better than a pixel. A wave simulation combines each pixel with its neighbors. A table can fill in a loop, or a field that several materials read.

[Render graph API](../api/render.md#compute-passes) lists its options and the bindings that its shader declares. The pass is in [compute.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/compute.rs).

```ts
const field = render.addPass({
  kind: 'compute',
  description: defineFeature({ name: 'ripples', frame: 'background', kind: 'compute', outputs: { ripples: { default: 'black' } } }),
  wgsl: ripples,
  fallback: { wgsl: ripplesEverywhere },
});
const water = materials.unlit({ map: textures.fromPass(field) });
```

`ripples` is the compute shader and `ripplesEverywhere` its WebGL2 fallback. The [Ocean demo](https://github.com/null3d-engine/null3d/tree/main/examples/ocean) runs compute passes through the water add-on, with both shaders in a whole sketch.

- Materials, effects and passes sample the pass's texture in the same frame. The graph orders the pass before them.
- A compute shader declares the bindings itself. Group 0 holds the pass's block at binding 0 and its storage texture at binding 1. Group 1 holds the textures of the `textures` option, in that order.
- A compute shader reads a texture of one layer at the layer that the block names: `u7.w` for the first texture, `u7.z` for the second. Another texture of the same size can hold layer 0. See [what the shader declares](../api/render.md#what-the-shader-declares).
- The storage texture is read as an array of one layer, so the shader writes layer 0.
- WebGL2 has no compute shaders. Give the pass a `fallback` that does the same work for each pixel, or leave it out and let the call throw on WebGL2.
- Change the values with `render.setPassUniforms(pass, values)`.
- The texture holds zeros until the pass runs. A reader shows nothing before that.

## Errors

| Code | Cause |
| --- | --- |
| [E1215](../errors/E1215.md) | WGSL that the null3D Vite plugin did not compile, or compiled WGSL of another kind, such as a material's. |
| [E1216](../errors/E1216.md) | A uniform or a texture that the WGSL does not declare, or a value of the wrong kind. |
| [E1213](../errors/E1213.md) | A ninth effect, or a `bloomLevel` missing from an effect whose WGSL calls `effectBloom`. |
| [E1203](../errors/E1203.md) | An `order` that is not a number. |
| [E1101](../errors/E1101.md) | `setEffectUniform` on an effect that `removeEffect` removed, or a call on a render pass that `render.removePass` removed. |
| [E1220](../errors/E1220.md) | Options that `render.addPass` does not take, such as a reflection's plane without a point, a full-screen pass with both a `size` and a `scale`, or a texture name that another pass writes. Development builds alone check the options of scene, reflection and full-screen passes, so test a pass in a development build. |
| [E1502](../errors/E1502.md) | A name in `reads` that no pass writes. |
| [E1503](../errors/E1503.md) | A `writes` name that the engine's own passes write, such as `sceneColor`. |
| [E1504](../errors/E1504.md) | A pass that reads its own texture, or passes that read each other's textures. |

## Related pages

- [Post-processing API](../api/post.md): `post.addEffect`, `post.setEffectUniform`, `post.removeEffect` and `post.set`.
- [Render graph API](../api/render.md): `render.addPass`, `render.setPassUniform`, `render.setPassEnabled`, `render.removePass` and `render.dumpGraph`.
- [The security camera demo](https://github.com/null3d-engine/null3d/tree/main/examples/security-camera): a scene pass whose texture a monitor shows.
- [The post effects demo](https://github.com/null3d-engine/null3d/tree/main/examples/post-effects): its effect code lives in the [lens-kit add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/lens-kit), which the demo imports.
- [The custom shader inputs demo](https://github.com/null3d-engine/null3d/tree/main/examples/shader-inputs): a custom material's shader, uniforms and textures.
- [The post-processing chain](../concepts/post-processing.md): where effects run, and the built-in effects.
- [Custom shaders](custom-shaders.md): the WGSL build, uniforms and the shader library.
- [Porting post-processing](../porting/threejs-postprocessing.md): three.js's `ShaderPass` and effect passes.
