---
id: shaders/surface-functions
title: Surface functions
summary: "The surface record; normals for the diffuse light and the sky's light; occlusion counted once; uniforms and textures; reflections; transmission; light through thin surfaces; clear coat and sheen; vertex-offset functions; the coverage of a shadow caster and where its lookup reads; a material's own lobe; values per row of a batch; second texture coordinates, pixel position and instance index."
---

# Surface functions

A surface function changes how a material's surface looks, and keeps the engine's lighting. You write it in WGSL. For each pixel, the engine gives it a `SurfaceInput`, and it returns a `Surface`: the base color, roughness, metalness, normal and light of that point. The engine then lights the surface with the scene's lights and shadows, as it lights a standard material. The function works on every GPU path, because the null3D Vite plugin builds it into the standard material's shader for WebGPU and WebGL2.

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

const stripes = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let stripe = step(0.5, fract(input.uv.x * 12.0));
    s.baseColor = mix(s.baseColor, vec3f(0.05), stripe);
    s.emissive += vec3f(1.0, 0.35, 0.05) * stripe;
    return s;
}
`;

export default defineSketch(({ scene, geometry, materials }) => {
  // A camera and lights, as on the Scene page, go here.
  const glowing = materials.shader({ wgsl: stripes, color: '#c0c4cc', roughness: 0.7 });
  scene.createMesh({ mesh: geometry.sphere(), material: glowing });
});
```

![Two rows of spheres and planes. The top row pairs three standard materials with surface functions that keep their look. The bottom row shows surface functions that change it: glowing stripes, colored rings and a plane colored by its face.](../images/shaders/surface-functions/custom-surface.webp)

Top row: each pair must match. Bottom row: surface functions that change the look.

## Make a custom material

`materials.shader(options)` makes a custom material. Its `wgsl` option holds the WGSL. Its `uniforms` and `textures` options give the values of the WGSL's [uniforms](#uniforms) and [textures](#textures). Its other options are those of `materials.standard`, but the texture maps, which a custom material samples as textures of its own. [Materials](../api/materials.md) lists them. The contract is in [material.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/material.rs).

The [shader inputs demo](https://github.com/null3d-engine/null3d/tree/main/examples/shader-inputs) shows a custom material that reads `input.instance` and object values. [material.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/material.rs) composes the function with the engine's template.

- Write the WGSL in a template literal right after a `/* wgsl */` comment, or in a `.wgsl` file that your sketch imports. The plugin compiles it while Vite serves or builds the project. [Custom shaders](../guides/custom-shaders.md) says how.
- The WGSL declares `fn surface(input: SurfaceInput) -> Surface`, `fn vertexOffset(input: VertexInput) -> vec3f` ([vertex offsets](#vertex-offsets)), `fn lobe(input: LobeInput) -> vec3f` ([a material's own lobe](#a-materials-own-lobe)), `fn coverage(input: SurfaceInput) -> f32` ([shadows](#shadows)), or some of them, and no `@vertex` or `@fragment` entry point. A surface that shows its own color with no light declares `fn unlit(input: SurfaceInput) -> vec4f` in place of `surface` ([unlit surfaces](#unlit-surfaces)). For a look that the engine's lighting cannot give, write a [full shader](../guides/custom-shaders.md#full-shaders) instead.
- `set()` changes the standard values, such as `color` and `roughness`, as it does for a standard material. The surface function sees them through `defaultSurface`.
- Materials made from the same WGSL share one shader. Make one material for each look, as you do for standard materials.
- A mesh needs texture coordinates to draw with a custom material. The geometry generators give every mesh texture coordinates. For a mesh from `geometry.fromArrays`, pass `uvs`.

## The surface input

The engine fills a `SurfaceInput` for each pixel. Positions and directions are in world space, relative to the camera. The engine draws everything relative to the camera, so these values stay precise far from the origin of the world. The input and surface structs, and the template that the engine builds them into, are in [lit.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lit.wgsl).

| Field | Type | What it holds |
| --- | --- | --- |
| `relativePosition` | `vec3f` | The position of the point, relative to the camera |
| `worldPosition` | `vec3f` | The position of the point in the world, with fewer digits far from the origin ([Built-in shader inputs](builtins.md#positions-relative-to-the-camera)) |
| `normal` | `vec3f` | The unit normal of the mesh, or of the triangle's face with `flatShading`. On the back face of a double-sided material, it faces the camera |
| `viewDirection` | `vec3f` | The unit direction from the point toward the camera |
| `vertexColor` | `vec4f` | The mesh's vertex color when the material has `vertexColors` and the mesh has colors, else white. It is multiplied by the row's color for a row of an instance batch with row values |
| `uv` | `vec2f` | The mesh's first texture coordinates |
| `uv1` | `vec2f` | The mesh's second texture coordinates, or its first on a mesh with one set |
| `frontFacing` | `bool` | True when the pixel shows the outside of the mesh: the side its vertex normals face. On the other side of a double-sided material it is false |
| `fragCoord` | `vec3f` | The pixel's position: `x` and `y` in pixels from the top left corner of the target, at the pixel's center, and `z` its depth, 1 at the near plane and 0 at the far plane |
| `instance` | `u32` | The instance's row in its batch, from 0. It is 0 for an object of the scene |

`fragCoord` counts from the top left on every GPU path, in the pixels of `frame.resolution`. GLSL's `gl_FragCoord` counts from the bottom left, so a port that reads `gl_FragCoord.y` reads `frame.resolution.y - input.fragCoord.y`.

`frontFacing` names the mesh's outside, not the GPU's front face. The two differ on a mesh with a negative scale, such as `scale: [-1, 1, 1]`: the GPU calls its outside the back, and `frontFacing` stays true there. `input.normal` follows the same side ([Mirrored objects](../api/materials.md#mirrored-objects-and-negative-scales)).

The plugin gives a material the inputs that cost something only where its WGSL reads them: `uv1`, `colors`, `instance`, `vertexRecord`, `tangent`, and the object's matrices and id. [Built-in shader inputs](builtins.md#what-the-inputs-cost) lists their costs.

## Built-in values

Besides its inputs, a custom material reads the built-in values `frame`, `camera`, `object` and `material` anywhere in its WGSL. The sketch time, `frame.time`, animates a look. The origin of each object, `object.position`, gives each object its own look from one material. On the rows of a batch made with `values: true`, `object.values` holds the row's four numbers, such as a phase or a tint ([Instances and batching](../concepts/instances.md#per-row-values)).

The material also reads the camera's `view`, `projection`, `near` and `far`, and the object's `worldMatrix`, `normalMatrix` and `id`. [Built-in shader inputs](builtins.md) lists every field.

## The surface

A `Surface` holds the values that the engine lights. Colors are linear, as the engine's lighting works in linear color.

| Field | Type | What it holds |
| --- | --- | --- |
| `baseColor` | `vec3f` | The base color: the color of diffuse light, and of a metal's reflections |
| `alpha` | `f32` | The opacity, from 0 to 1. With `alphaMode: 'mask'`, the point draws only where it reaches `alphaCutoff`, and with `alphaMode: 'blend'`, it blends with what lies behind |
| `metalness` | `f32` | 0 for a surface such as paint or plastic, and 1 for a metal |
| `roughness` | `f32` | The perceptual roughness: 0 is a mirror, and 1 is fully matte |
| `normal` | `vec3f` | The unit normal that lights the point, in world space |
| `diffuseNormal` | `vec3f` | The unit normal that lights the sun's diffuse light and the ambient and hemisphere lights at the point, in world space. It starts as the input's normal; the specular and the light through the point keep `normal` ([A normal for the diffuse light](#a-normal-for-the-diffuse-light)) |
| `ambientNormal` | `vec3f` | The unit normal that lights the sky's light alone at the point, in world space: the ambient and hemisphere lights and the environment's diffuse light. It starts as the input's normal; the sun keeps `diffuseNormal` ([A normal for the sky's light](#a-normal-for-the-skys-light)) |
| `emissive` | `vec3f` | Light that the point gives off itself, added after lighting |
| `occlusion` | `f32` | How much of the ambient light and the irradiance reaches the point, from 0 to 1. |
| `occlusionDirect` | `f32` | How much `occlusion` also shades direct light, from 0 to 1. It starts at 0 ([Occlusion in direct light](#occlusion-in-direct-light)) |
| `occlusionByMinimum` | `bool` | True to join `occlusion` with screen-space ambient occlusion by the smaller of the two, not by their product. It starts false ([Occlusion counted once](#occlusion-counted-once)) |
| `irradiance` | `vec3f` | Baked light that reaches the point, such as a light map's, added to the ambient light |
| `lobe` | `vec4f` | Four values for the material's own lobe function ([A material's own lobe](#a-materials-own-lobe)) |
| `shadowOffset` | `vec3f` | Where the sun's shadow lookup reads, relative to the point and in world space: zero by default, so the lookup reads the point itself ([Shadows](#shadows)) |
| `lampOffset` | `vec3f` | Where the point, spot and area lights light the point, relative to it and in world space: their distance, cone and shadow count from there. It starts at zero ([Shadows](#shadows)) |
| `faceShade` | `f32` | How far the sun and the lamps fade out before the edge of the lit side, from 0 to 1, so the mesh's triangles do not show there. It starts at zero ([Shadows](#shadows)) |
| `sunlight` | `f32` | How much of the sun's light the surface's own relief lets through, from 0 to 1. The sun's shadow and this value join by the smaller of the two. It starts at one ([Relief in a surface function](#relief-in-a-surface-function)) |
| `reflection` | `vec4f` | Light from the mirror direction in `rgb`, such as a reflection pass's color, and in `a` how much of it takes the place of the environment's reflection, from 0 to 1 ([Reflections](#reflections)) |
| `transmission` | `f32` | How much of the light behind the point passes through it, from 0 to 1, in a material that lets light through ([Transmission](#transmission)) |
| `transmissionColor` | `vec3f` | The linear color that the light behind takes as it passes through by `transmission`. It starts as the material's color times the vertex color ([A color for the light that passes](#a-color-for-the-light-that-passes)) |
| `thickness` | `f32` | The thickness of the volume under the point, in the mesh's own units, which bends the light that passes through |
| `diffuseTransmission` | `f32` | How much of the point's diffuse light passes through to the other side, from 0 to 1, in a material that lets light through thin surfaces ([Light through thin surfaces](#light-through-thin-surfaces)) |
| `diffuseTransmissionColor` | `vec3f` | The linear color that tints the light that passes through to the other side |
| `diffuseTransmissionNormal` | `vec3f` | The unit normal of the side that the light through the point shows on, in world space: the light that falls on the reverse of it passes through. It starts as the input's normal ([Light through thin surfaces](#light-through-thin-surfaces)) |
| `clearcoat` | `f32` | How much of a clear coat covers the point, from 0 to 1 ([Clear coat and sheen](#clear-coat-and-sheen)) |
| `clearcoatRoughness` | `f32` | The coat's perceptual roughness, from 0 to 1 |
| `clearcoatNormal` | `vec3f` | The coat's unit normal in world space. It starts as the input's normal, before any normal map bends the surface under it |
| `sheenColor` | `vec3f` | The linear color of the sheen of cloth and velvet. Black gives none |
| `sheenRoughness` | `f32` | The sheen's perceptual roughness, from 0 to 1 |
| `iridescence` | `f32` | How much a thin film above the point tints its reflection, from 0 to 1 ([Iridescence and anisotropy](../api/material-layers.md#iridescence-and-anisotropy)) |
| `iridescenceIor` | `f32` | The film's index of refraction, 1 or more |
| `iridescenceThickness` | `f32` | The film's thickness in nanometers |

`defaultSurface(input)` returns the surface that the material's own options make. The base color is `color` times the vertex color, which a row of an instance batch with row values multiplies by the row's color. `metalness`, `roughness` and the emissive light come from the options too. The normal, the diffuse normal, the sky's normal and the normal of the light through the point are the input's normal.
The occlusion is 1, and it multiplies screen-space occlusion. The irradiance and the reflection are zero. The transmission, the thickness, the diffuse transmission and its color, and the layers' values are the material's, and the coat's normal is the input's. Start from it, and change only the fields that your look needs:

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // A darker, glossier surface toward the bottom of the texture.
    s.baseColor *= mix(0.3, 1.0, input.uv.y);
    s.roughness = mix(0.2, s.roughness, input.uv.y);
    return s;
}
```

To show a value while you work on a function, put it in the emissive light and make the base color black: `s.emissive = vec3f(value); s.baseColor = vec3f(0.0);`.

## Uniforms

Uniforms are values of your own that a surface function reads, and that `set()` changes at any time. Declare them once in the WGSL, as the fields of `struct Uniforms`, and read them from `material`:

```ts
// sketch.ts
const rings = /* wgsl */ `
struct Uniforms {
    tint: vec3f,
    width: f32,
    count: u32,
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let t = fract(input.uv.y * f32(material.count));
    s.baseColor = mix(s.baseColor, material.tint, step(1.0 - material.width, t));
    return s;
}
`;

// In the setup:
const banded = materials.shader({
  wgsl: rings,
  roughness: 0.6,
  uniforms: { tint: '#ff6a00', width: 0.5, count: 4 },
});
// At setup, or for several values at once.
banded.set({ count: 6, roughness: 0.3 });
```

- The `uniforms` option gives each uniform its first value. A uniform without one starts at 0.
- `set()` takes uniforms and standard values in one call. It changes only what you pass, and it checks every value before it changes any.
- A field can be an `f32`, an `i32` or a `u32`, which take a number, or a `vec2f`, `vec3f` or `vec4f`, which take an array of numbers. An `f32` and each number of an array take any value from about -3.4e38 to 3.4e38, the range that stays finite as a 32-bit float. A `vec3f` also takes a hex color, as `color` takes it, and converts it from sRGB to linear. An `i32` or a `u32` holds whole numbers up to 16,777,216 in size.
- The uniforms fit in 32 numbers, less one for each texture. Each `vec3f` and `vec4f` starts a group of four, and each `vec2f` starts at an even place, so order small fields after large ones to fit more.
- A field cannot have the name of a standard value, such as `color` or `roughness`, because `set()` takes those too.
- Each material made from the WGSL has its own values, so one WGSL serves many looks.
- In TypeScript, the `uniforms` option and `set()` take only the struct's names, each with a value of its kind. A wrong name fails the type check, as [Typed uniforms](../guides/custom-shaders.md#typed-uniforms) explains.

`set()` throws [E1216](../errors/E1216.md) for a name that is not a uniform, and for a value of the wrong kind. The build stops at a field of another type, or at the first field past the 32 numbers. The types are in [wgsl-uniforms.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/wgsl-uniforms.ts), and the build packs them in [uniforms.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/uniforms.rs).

A value that changes every frame goes through `material.setUniform('count', 6)`, which allocates nothing; [Changing a material](../api/materials.md#changing-a-material) gives the reason.

## Textures

A custom material samples textures of your own, such as a matcap, a mask or a height map. Declare each one in the WGSL as a variable of type `texture_2d<f32>`, without `@group` or `@binding`. The engine binds it, and declares its sampler as the texture's name followed by `Sampler`. Then give the textures by name in the `textures` option:

```ts
// sketch.ts
const worn = /* wgsl */ `
var detail: texture_2d<f32>;
var wear: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor *= textureSample(detail, detailSampler, input.uv * 4.0).rgb;
    let worn = textureSample(wear, wearSampler, input.uv).r;
    s.roughness = mix(s.roughness, 0.25, worn);
    return s;
}
`;

// In the setup:
const detail = await assets.loadTexture('/textures/detail.ktx2', { colorSpace: 'srgb', wrap: 'repeat' });
const wear = await assets.loadTexture('/textures/wear.png', { colorSpace: 'linear' });
const metal = materials.shader({ wgsl: worn, color: '#b0b4b8', textures: { detail, wear } });
```

- Sample a texture with the WGSL texture functions: `textureSample`, `textureSampleLevel`, `textureSampleBias`, `textureSampleGrad`, `textureGather` and `textureLoad`. `textureDimensions` and `textureNumLevels` work too. Pass the texture straight to the function. The engine keeps each texture as a layer of a texture array, so it adds the layer to each such call. A texture cannot go to a function of your own, so sample it where you need it.
- `textureGather` draws on WebGPU alone: WebGL2's shader language has no gather, so a material that uses it fails to link there. Read the four texels with `textureLoad` where a material draws on both paths.
- A texture array declares `var name: texture_2d_array<f32>;` instead, and the surface function picks the layer. Give the slot a texture of several layers, and each texture function takes the layer after the coordinates: `textureSampleLevel(facades, facadesSampler, uv, layer, 0.0)`.
- The layer is the texture's own, from 0 to its depth less 1, so one array serves every facade or window in a set and the shader chooses one for each pixel. `textureNumLayers(name)` gives the number of layers. A texture of one layer serves too, and its layer is 0. A texture array takes one map slot and one number of the uniforms, as a 2D texture does.
- A vertex offset samples textures too, with `textureSampleLevel` or `textureLoad`, as WGSL allows in a vertex shader. A height map then moves each vertex.
- Each texture's sampler takes the `wrap` and `filter` options of the texture. The `colorSpace` option says whether sampling turns sRGB colors into linear ones, as for the maps of a standard material.
- Until a texture's image is on the GPU, sampling it gives white: `vec4f(1.0)`. So does a texture that the WGSL declares and the `textures` option does not give. Multiply by a texture, and the material draws with its own values until the image arrives.
- A material samples up to 6 textures. Each texture takes one of the 32 numbers of the uniforms, so a material with 2 textures has 30 numbers for its uniforms. On WebGL2, a material whose textures and maps together pass the shader stage's texture units is refused with [E1209](../errors/E1209.md).
- [`setMaps`](../api/materials.md#changing-the-textures-of-a-custom-material) changes the textures of a material by name, with no new shader. Make a second material where two objects need different textures at the same time.
- A texture is 2D, with one layer: an image, a KTX2 file or data with a depth of 1. A texture array comes from `textures.fromData` with a `depth`, or from a KTX2 file that holds layers, and its layers all have the texture's size. Data textures of `rgba16float` sample with filtering too.
- In TypeScript, the `textures` option takes only the names that the WGSL declares. A wrong name fails the type check.

<details>
<summary>Technical details: texture units on WebGL2</summary>

On WebGL2 the engine's lighting takes 7 of a fragment shader's texture units, which are at least 16. A lit material with all 6 textures thus leaves 3 units free on a device with 16. The engine refuses the material before the device fails to link its shader.

</details>

A facade material samples one texture array of six window images, and picks the window for each pixel:

```ts
// sketch.ts
const facade = /* wgsl */ `
var facades: texture_2d_array<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let layer = clamp(i32(input.uv.x * 6.0), 0, 5);
    let window = textureSampleLevel(facades, facadesSampler, input.uv, layer, 0.0).rgb;
    s.baseColor *= window;
    s.emissive = window * 0.4;
    return s;
}
`;

// In the setup:
const facades = textures.fromData({ width: 64, height: 64, depth: 6, data: windowImages, colorSpace: 'srgb' });
const wall = materials.shader({ wgsl: facade, textures: { facades } });
```

`materials.shader` throws [E1216](../errors/E1216.md) for a texture name that the WGSL does not declare, for a value that is not a texture, and for a texture of several layers in a slot that a `texture_2d<f32>` declaration takes. The build stops at these problems:

- A texture of another type, or a texture with `@group` or `@binding`.
- A sampler that the WGSL declares itself.
- A seventh texture.
- A texture that does not go straight to a texture function.
- `textureNumLayers` of a texture that the WGSL declares as a 2D texture.

Full shaders take no textures. The shader crate's texture rules are in [textures.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/textures.rs).

## Unlit surfaces

A surface that shows its own color, such as a glow, a hologram's light or a Gaussian splat, declares `fn unlit(input: SurfaceInput) -> vec4f` in place of `surface`. It returns the pixel's linear color and its opacity. The engine shows that color with the fog, the exposure and the output that a lit surface's light gets, and with no lights, shadows, reflections or ambient occlusion. So each pixel costs a small share of a lit one, which matters where many pixels overlap.

```wgsl
fn unlit(input: SurfaceInput) -> vec4f {
    let corner = input.uv * 2.0 - 1.0;
    return vec4f(1.0, 0.8, 0.4, exp(-4.0 * dot(corner, corner)));
}
```

- The function reads the same input as a surface function: the uniforms, the textures, the row values and the scene's depth. A `vertexOffset` and a `coverage` function work beside it.
- The material's alpha mode applies to the opacity it returns, as to a surface's `alpha`. A masked shadow caster tests the same opacity, unless the WGSL declares `coverage`.
- `discard` in the function drops the pixel, which saves its blend. Write it once, after a test that holds all the reasons, as the guide to [full shaders](../guides/custom-shaders.md) explains. The material's mask and a fade between levels of detail are tests of their own beside yours. With a mask, return an opacity of 0 in place of `discard`, and the mask's own test drops the pixel.
- `surface` and `lobe` light a surface, so the build refuses WGSL that declares either beside `unlit`.

## Drop pixels with discard

`discard` also works in a `surface` function, and the pixel then shows what lies behind it. Prefer `alphaMode: 'mask'` with `s.alpha`, which also smooths the edge and cuts the shadow. Use `discard` for a hole that no opacity describes.

A material whose WGSL uses `discard` stays out of the [depth prepass](../concepts/quality-presets.md#the-depth-prepass), because the prepass would fill its holes. The passes that read the prepass's depth, such as ambient occlusion, then do not see its surface.

One WGSL often serves solid parts and parts with holes, with a uniform that picks between them. Give the solid part's material `discards: false`, and it draws in the prepass as other solid surfaces do:

```ts
const solid = materials.shader({ wgsl: leafShader, uniforms: { holes: 0 }, discards: false });
```

The engine cannot check this. If a pixel of such a material does reach the `discard`, it stays black.

WGSL that writes `frag_depth` or `sample_mask` stays out of the prepass too, and `discards: false` turns off that rule as well. Do not set it on a material that writes either one.

## A normal for the diffuse light

A surface can light its diffuse and ambient light by a normal of its own, and keep `s.normal` for its gloss and the light through it. A crown of leaves uses this: the crown's outward normal lights the diffuse light, so the crown reads as the volume it stands for, while each leaf keeps its own normal for the gloss and the sun through it.

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.normal = leafNormal;
    s.diffuseNormal = crownNormal;
    return s;
}
```

- `diffuseNormal` starts as the mesh's normal. A material that never sets it draws as it did.
- The sun's diffuse light and the ambient and hemisphere lights use `diffuseNormal`. The specular, the reflection and the diffuse transmission keep `s.normal`.
- The point and spot lights keep `s.normal` for their diffuse light too. So do the environment's diffuse light, the reflection probes and the probe grid. To light those by a normal of their own, set `ambientNormal` ([A normal for the sky's light](#a-normal-for-the-skys-light)).
- The engine compiles the second normal into the material's builds alone, where its WGSL names the field. A material that does not name it takes the template's single-normal path, so it pays nothing.

## A normal for the sky's light

A surface can light the sky's light by a normal of its own, and keep its other normals for the sun. The sky's light is the ambient and hemisphere lights and the environment's diffuse light. It also takes in the diffuse light of the reflection probes and the probe grid.

A crown of leaves uses this with a bent normal, the mean open direction from each point toward the sky. A leaf deep in the crown then takes its sky light from the gaps above it. The sun still lights it by its own normal.

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.normal = leafNormal;
    s.ambientNormal = openSkyNormal;
    return s;
}
```

- `ambientNormal` starts as the mesh's normal, the input's `normal`.
- It takes the place of `diffuseNormal` for the sky's light. With both set, the sun's diffuse light takes `diffuseNormal`, and the sky's light takes `ambientNormal`.
- The direct lights keep their own normals: the sun, the fill lights, and the point, spot and area lights. So do the specular light, the reflection and the light through the point.
- The engine compiles the third normal into the material's builds alone, where its WGSL names the field. A material that does not name it pays nothing, and its builds stay as they were.

## Occlusion counted once

`s.occlusion` darkens the light that reaches the point from all directions: the ambient and hemisphere lights, the environment's light and the probes' light. Where [ambient occlusion](../concepts/post-processing.md#ambient-occlusion) draws, the engine multiplies `s.occlusion` by the screen's occlusion. That suits an occlusion map, which holds creases too small for the screen to see.

An occlusion that a bake took from the same shapes that ambient occlusion sees darkens twice instead. A crown's occlusion, baked from its own leaves, is such an occlusion. Set `s.occlusionByMinimum` to `true`, and the engine takes the smaller of the two, so the shade counts once:

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = crownVisibility;
    s.occlusionByMinimum = true;
    return s;
}
```

- `occlusionByMinimum` starts false, and the two multiply.
- Leave `s.occlusionDirect` at 0 with it. The shadow maps already hold the shade of the shapes that such an occlusion comes from.
- Where ambient occlusion does not draw, both ways give `s.occlusion`.
- The engine compiles the choice into the material's builds alone, where its WGSL names the field. A material that does not name it pays nothing, and its builds stay as they were.

## Occlusion in direct light

`s.occlusion` leaves the sun and the lamps alone. Cracks and mortar joints are too small for a shadow map, so on scanned stone, wood and ground, let the occlusion shade direct light too:

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = textureSample(ormMap, ormMapSampler, input.uv).r;
    s.occlusionDirect = 1.0;
    return s;
}
```

- 0 leaves direct light whole, and 1 gives the full shade. [Cracks in direct light](../api/materials.md#cracks-in-direct-light) says how much light a crack keeps, and what a map needs.
- It dims the sun, every lamp, and the `irradiance` that a material's own `lobe` gets.
- The engine compiles the field into the material's builds alone, where its WGSL names it. Every lit shader holds the rule for the shade itself, which adds about 1% to the size of its file.

## A material's own lobe

A material can add its own specular lobe beside the base lobe. Declare `fn lobe(input: LobeInput) -> vec3f` next to its surface function. The engine calls it for the main directional light, and for each point and spot light that reaches the surface. It adds the color it returns to that light's specular.

```wgsl
fn lobe(input: LobeInput) -> vec3f {
    // A red rim where the surface nearly faces the light.
    let rim = 1.0 - saturate(dot(input.normal, input.light));
    return input.specular * rim * rim * vec3f(1.0, 0.2, 0.1);
}
```

| Field | Type | What it holds |
| --- | --- | --- |
| `normal` | `vec3f` | The surface's unit normal in world space |
| `view` | `vec3f` | The unit direction from the surface toward the camera |
| `light` | `vec3f` | The unit direction from the surface toward the light |
| `half` | `vec3f` | The unit half vector between the light and the view, or zero where the two cancel and no unit bisector exists |
| `roughness` | `f32` | The surface's perceptual roughness, after the engine's filter |
| `f0` | `vec3f` | The specular reflectance at normal incidence |
| `specular` | `vec3f` | The specular radiance that the base lobe reflects from the light, before the layers |
| `irradiance` | `vec3f` | The light's irradiance on the surface: the cosine, the color, the shadow and the shade of cracks |
| `values` | `vec4f` | The four values that the surface function wrote to `s.lobe` |

The surface function passes four values to the lobe through `s.lobe`, and the lobe reads them as `input.values`. Use them for what the lobe needs from the surface, such as a footprint, a mask or a random value. `defaultSurface` leaves them zero.

The engine calls the lobe once for the main directional light and once for each point and spot light that reaches the surface. Area lights, and the ambient, hemisphere and environment light, draw with the base lobe only. A material that declares no lobe pays nothing, and the lobe runs in the builds of a material that declares one alone. A light that the lobe answers for costs it one call at each pixel that the light reaches.

## Reflections

A [reflection pass](../api/render.md#reflection-passes) draws the camera's view mirrored across a plane, such as water or a polished floor. A surface function reads its texture where the surface shows on the screen, and puts the color in the surface's `reflection`:

```wgsl
#import null3d::reflection::{rippled_reflection}

var mirror: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // A rippled normal moves the place where the surface reads the reflection.
    let place = rippled_reflection(
        camera.viewProjection,
        input.relativePosition,
        s.normal,
        vec3f(0.0, 1.0, 0.0),
        2.0,
    );
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, place.xy, 0.0).rgb, place.z);
    return s;
}
```

Give the pass's texture to the material with `textures: { mirror: textures.fromPass(pass) }`.

- The engine lights `reflection.rgb` as the light that arrives from the mirror direction. It takes the place of that share of the environment's reflection. The material's Fresnel, metalness, specular values and roughness weigh it as they weigh the environment. Water then reflects little when you look straight down at it, and much at a low angle. A metal with roughness 0 is a perfect mirror.
- With `a` at 1, the reflection replaces the environment's reflection. Values between 0 and 1 mix the two. The environment's diffuse light stays.
- The reflection works with or without an environment.
- `rippled_reflection(viewProjection, position, normal, plane, reach)` gives what a rippled surface mirrors, for any camera: the texture coordinates in `xy`, and in `z` the share of the mirror to use. Pass the surface's normal and the normal of the pass's plane, both in the world. `reach` is about how far the mirrored things stand from the surface, in the scene's units. A larger `reach` moves the reflection further. The share falls to 0 where a ripple looks past the picture's border or down into the plane. As the reflection's `a`, it lets the environment's light fill in there.
- A flat mirror needs no normal: `reflection_uv(clip, vec2f(0.0))` gives the place of the point whose clip position is `clip`. The texture holds the mirrored image, so both functions turn the screen's x around.
- Roughness does not blur the reflection, which keeps the pass's resolution. A reflection at a quarter of the render size looks soft.

## The scene's depth

A surface function reads the depth of the opaque scene behind its point. The engine copies that depth after the opaque pass, and a blended surface draws after the copy. Declare the input with `sceneInputs: ['sceneDepth']`, then call one of the helpers:

| Function | What it gives |
| --- | --- |
| `sceneDepth(uv)` | The scene's depth at the screen's place `uv`: 1 at the camera's near plane and 0 at its far plane, and 0 where nothing drew |
| `sceneDistance(uv)` | The distance in front of the camera of the surface at `uv`, in world units |

```wgsl
#import null3d::depth::{is_orthographic, linear_depth, orthographic_depth_to_view_z}

struct Uniforms { shallow: vec3f, deep: vec3f, foam: vec3f }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let uv = input.fragCoord.xy / frame.resolution;
    // The distance in front of the camera, as sceneDistance converts the copy's.
    let distance = select(
        linear_depth(input.fragCoord.z, camera.near, camera.far),
        -orthographic_depth_to_view_z(input.fragCoord.z, camera.near, camera.far),
        is_orthographic(camera.projection),
    );
    // The water's depth along the view ray: the gap to the surface behind the sheet.
    let gap = max(sceneDistance(uv) - distance, 0.0);
    s.baseColor = mix(material.shallow, material.deep, smoothstep(0.05, 1.5, gap));
    // Foam where an opaque surface nearly touches the sheet.
    s.baseColor = mix(s.baseColor, material.foam, 1.0 - smoothstep(0.0, 0.12, gap));
    s.alpha = smoothstep(0.0, 0.12, gap);
    return s;
}
```

- `input.fragCoord` counts pixels from the top left on both GPU paths, so `input.fragCoord.xy / frame.resolution` is the screen's place.
- The water's depth is the gap between the sheet and the surface behind it, not the distance to that surface alone. A shore that fades its alpha over the last centimeters of the gap ends softly against the bank, instead of on the sheet's edge.
- Read the helpers in the surface function, not in a vertex offset. The depth belongs to the pixels, and the vertex stage does not bind it.
- A surface that draws before the copy exists reads 0, the far plane. That is a surface in the opaque pass, and any surface in a scene pass or a reflection pass.
- The engine makes the copy while a material that declares the input draws, whatever the quality preset says.
- `sceneDistance` takes a perspective and an orthographic camera. On WebGL2, the values are the depth that the device stores, so a device that draws `reversed-gl` depth gives less precise distances.
- A material that reads the scene's depth takes up to 6 textures of its own, as every custom material does. The copy of the depth binds in a group of its own, so it takes none of their slots.
- Development builds throw [E1217](../errors/E1217.md) when the declaration and the WGSL disagree.

[Custom materials](../api/materials.md#the-scene-behind-a-surface) gives the options and the cases where an input is absent.

## Transmission

A surface that lets light through shows what lies behind it, bent by its normal and its volume, as [Transmission](../api/material-layers.md#transmission) on the Material layers page describes. A surface function sets how much light passes with the surface's `transmission`, and how deep the volume is with its `thickness`. Water whose ripples bend the stones on its bed only needs a normal:

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let slope = vec2f(cos(p.x * 3.1 + frame.time), cos(p.y * 4.7 + frame.time * 1.3)) * 0.1;
    s.normal = normalize(vec3f(-slope.x, 1.0, -slope.y));
    s.transmission = 1.0;
    return s;
}
```

```ts
const water = materials.shader({
  wgsl: rippled, ior: 1.33, roughness: 0.05, transmission: 1, thickness: 0.6,
  attenuationColor: '#6fc4b8', attenuationDistance: 1.2,
});
```

- Only WGSL that sets or reads the surface's `transmission` builds the shaders that let light through. The material also needs the `transmission` option at creation. Without the WGSL, the option throws [E1217](../errors/E1217.md).
- The engine bends the light by the surface's normal, so ripples move what shows through.
- The light from behind takes the place of that share of the diffuse light, times the base color, and the reflections stay.

### A color for the light that passes

`s.baseColor` colors both the light that the surface scatters and the light that passes through it. Some surfaces need a color for each. Stained glass under a pale layer of dust scatters pale light, and the light from behind keeps the glass's red. Set `s.transmissionColor` for the light that passes:

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let glass = textureSample(panes, panesSampler, input.uv).rgb;
    s.transmissionColor = glass;
    s.baseColor = vec3f(0.75, 0.72, 0.66);
    s.transmission = 0.8;
    return s;
}
```

- `transmission` still sets the shares. Here a fifth of the light is the dust's, and the rest comes through the glass.
- The color works at every `roughness` and `thickness`. The attenuation of a thick volume multiplies it.
- It starts as the material's color. Give it a value wherever the function changes `s.baseColor`, or the light from behind keeps the material's color.
- It does not touch `diffuseTransmission`, whose tint is `s.diffuseTransmissionColor`.
- Only WGSL that names the field gets the code for it.

### Water seen from below

A camera that dips under the water sees the back faces of its surface. Give the material `doubleSided: true`, or the surface does not draw from below. Then branch on `input.frontFacing`:

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let slope = vec2f(cos(p.x * 3.1 + frame.time), cos(p.y * 4.7 + frame.time * 1.3)) * 0.1;
    s.normal = normalize(vec3f(-slope.x, 1.0, -slope.y));
    s.transmission = 1.0;
    if !input.frontFacing {
        // From below: the normal faces down, toward the camera, and the volume is thin.
        s.normal = -s.normal;
        s.thickness = 0.05;
        s.transmission = 0.9;
    }
    return s;
}
```

- Turn around a normal that the function builds, as above. On the side that faces away from the mesh's normals, `input.normal` already faces the camera, but a normal made from the ripples points up.
- Use a thin `thickness` from below. A thick volume bends the view of the world above too far.
- Leave out the [reflection](#reflections) from below. A reflection pass mirrors the world above the water, which a camera under the water does not see in its surface. A function that reads such a pass sets `s.reflection` back to zero on the back face.
- A [custom effect](../guides/custom-passes.md#example-under-the-water) gives the view under the water its color, its wobble and its caustics.

## Light through thin surfaces

A leaf, a petal or a blade of grass lets the light behind it through to its front, as [Light through thin surfaces](../api/material-layers.md#light-through-thin-surfaces) on the Material layers page describes. A surface function sets how much passes with the surface's `diffuseTransmission`, and its tint with `diffuseTransmissionColor`. Grass whose tips let more of the sun through than its roots:

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.diffuseTransmission = mix(0.2, 0.8, input.uv.y);
    s.diffuseTransmissionColor = s.baseColor * 1.6;
    return s;
}
```

```ts
const grass = materials.shader({
  wgsl: blades, color: '#4f8a2e', doubleSided: true, diffuseTransmission: 0.5,
});
```

- Only WGSL that sets or reads the surface's `diffuseTransmission` or `diffuseTransmissionColor` builds the shaders that light the back. The material also needs the `diffuseTransmission` option at creation. Without the WGSL, the option throws [E1217](../errors/E1217.md).
- The base color does not tint the light from behind. To tint it, set the color from the base color, as above.
- In an instance batch, the [row's color](../concepts/instances.md#per-row-colors) already tints the `diffuseTransmissionColor` that `defaultSurface` returns. `s.baseColor` holds the row's color too, so do not multiply the two.
- The light that falls on the reverse of `s.normal` passes through, unless the function names another side with `s.diffuseTransmissionNormal`. Soft grass needs one: its `s.normal` leans up, so that a field lights evenly, and a sun more than a little above the horizon then never counts as behind a blade. Name the side that the camera sees, and the lamps, the gloss and the front light keep `s.normal`:

```wgsl
s.normal = leaningNormal;
s.diffuseTransmissionNormal = sideThatTheCameraSees;
```

- Only WGSL that names `diffuseTransmissionNormal` builds it in. Other materials keep the builds that they had.

## Clear coat and sheen

A surface can have a clear coat and a sheen above it, as [Clear coat and sheen](../api/material-layers.md#clear-coat-and-sheen) on the Material layers page describes. A surface function sets them per point. A stone that is wet in its hollows needs a coat there, over a darker, smoother surface:

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz * 2.0;
    let wet = smoothstep(0.1, 0.5, sin(p.x + sin(p.y * 1.3)) * sin(p.y + sin(p.x * 0.7)));
    s.baseColor *= mix(1.0, 0.45, wet);
    s.roughness = mix(s.roughness, 0.3, wet);
    s.clearcoat = wet;
    s.clearcoatRoughness = 0.04;
    return s;
}
```

```ts
const stone = materials.shader({ wgsl: wet, color: '#8d8a84', roughness: 0.85 });
```

The [coat and sheen demo](https://github.com/null3d-engine/null3d/blob/main/examples/coat-and-sheen/surfaces.ts) sets a coat where wet cobbles catch the rain.

- Only WGSL that sets or reads one of the fields builds the shaders that light the layers. Such a material always has them, and its layer options give `defaultSurface` their values. A layer option on a material whose WGSL never names the fields throws [E1217](../errors/E1217.md).
- The three iridescence fields work as the coat's and the sheen's do. Anisotropy needs the standard material's tangent frame, which a surface function does not have, so a custom material cannot set it.
- Ripples on the water of a wet surface only need `clearcoatNormal`: the coat then shows them while the stone under it stays still.

## Vertex offsets

A vertex offset moves each vertex of the mesh before the engine places the object in the world. You write `fn vertexOffset`, which returns how far to move the vertex, in the mesh's own space. The engine then applies the object's transform and instancing, and lights the moved surface:

![Two planes bent into waves, a sphere swollen in bands, and a twisted torus beside a plain one, all moved by vertex offsets.](../images/shaders/surface-functions/vertex-offset.webp)

The wave from this section.

```wgsl
struct Uniforms { height: f32, waves: f32 }

fn vertexOffset(input: VertexInput) -> vec3f {
    let phase = input.uv.x * material.waves * 6.2831853;
    return vec3f(0.0, 0.0, sin(phase) * material.height);
}
```

The engine calls the function once for each vertex, with a `VertexInput`:

| Field | Type | What it holds |
| --- | --- | --- |
| `position` | `vec3f` | The vertex's position, in the mesh's own space. On a mesh of [leaf cards](../concepts/lod.md#leaf-cards), it is the position after the cards thin, so a wind offset sways the cards that draw |
| `normal` | `vec3f` | The vertex's unit normal, in the mesh's own space |
| `uv` | `vec2f` | The vertex's first texture coordinates |
| `uv1` | `vec2f` | The vertex's second texture coordinates, or its first on a mesh with one set |
| `colors` | `vec4f` | The mesh's vertex color, which a vertex offset reads as data, such as a branch index and a phase for wind. A material whose WGSL reads it draws only a mesh with vertex colors: a mesh without them draws nothing with it |
| `instance` | `u32` | The instance's row in its batch, from 0. It is 0 for an object of the scene |
| `vertexRecord` | `vec4f` | The mesh's four-number vertex record, for a generated shape: the position that the vertex takes at a coarser level of detail and that level's error, or whatever the shape writes. The mesh carries it with `geometry.fromArrays({ targets })` |
| `tangent` | `vec4f` | The mesh's tangent attribute, as the mesh stores it, which a vertex offset can read as data |

The vertex record reaches the vertex offset only where the WGSL reads it. It holds the shape's four numbers, a morphed mesh's morph data, or a mesh of leaf cards' card record, the anchor and rank of each vertex's card, never two of them.

The row lets a vertex offset lay out a batch by itself, with no values from the sketch. This one lines up a batch's rows in a ring of 64, each lifted by a wave:

```wgsl
fn vertexOffset(input: VertexInput) -> vec3f {
    let angle = f32(input.instance) / 64.0 * 6.2831853;
    let lift = sin(angle * 3.0 + frame.time) * 0.5;
    return vec3f(cos(angle) * 4.0, lift, sin(angle) * 4.0);
}
```

The [shader inputs demo](https://github.com/null3d-engine/null3d/tree/main/examples/shader-inputs) reads `input.instance` to give each instance a look of its own.

- One WGSL can hold a vertex offset and a surface function. They share the uniforms, and functions of your own that both call.
- The engine keeps the mesh's normals, so a moved surface lights as the unmoved one did. Give the material `flatShading: true` to light each face by its moved position, or bend `s.normal` in a surface function.
- Culling tests the mesh's bounding sphere. Vertices that move out of it can make the object vanish at the edge of the view. Give the object a sphere that holds them with `setBounds(center, radius)`, at setup, as [Objects and transforms](../api/objects.md) describes.
- Shadows follow the moved vertices. The material's shadow casters run the vertex offset too, with the same `frame`, `object` and `material` values, so a swaying surface casts a swaying shadow. Such casters draw again in every frame until the material gives their speed (below). A material whose offset follows only the view that draws the object declares `castsStill: true`: its casters hold their shadow while the light stands still, so the far shadow cascades stay cached. A new value of one of its uniforms still draws the shadow maps that hold it once.
- An offset that fades out with distance, such as wind, declares `swayDistance`: the distance from the camera out to which it moves. Fade the offset to nothing by that distance in the WGSL, and the engine stops counting the material's casters as moving once they stand beyond it. A far shadow cascade that only the sway reached then keeps the layer it holds. The [forest demo](https://github.com/null3d-engine/null3d/tree/main/examples/forest)'s tree material, from the shared [sway material](https://github.com/null3d-engine/null3d/blob/main/examples/lib/sway.ts), does both from one value.
- An offset that sways in place tells the engine the most that it moves any vertex in a second, in meters: `material.setSwaySpeed(flat, perScale)`. `flat` counts for every copy, and `perScale` adds that much for each unit of a copy's own scale. The far shadow cascades then keep their turns until a shadow may have moved by a texel of their map ([Update rates](../concepts/shadows.md#update-rates)). Work it out from the formula of your offset: a sine of reach `a` meters and rate `w` radians a second moves by at most `a * w`. Give a number that is never too small, and call it again when the motion speeds up or slows down. A wind add-on's `field.pace` gives the air's own numbers for this.

## Cut-out shapes

A masked material takes its shape from the surface's `alpha`. Set it from a texture, a pattern or the shape of the card, and give the material `alphaMode: 'mask'`:

```wgsl
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // Keep the round middle of a square card, so it reads as a leaf.
    let across = input.uv.x - 0.5;
    let up = input.uv.y - 0.5;
    s.alpha = step(length(vec2f(across, up)), 0.5);
    return s;
}
```

`alphaToCoverage` smooths the cut edges over about a pixel, as it does for a standard material. `alphaMode: 'hash'` draws a share of the points that the alpha sets. Only WGSL that sets or reads the surface's `alpha` has these builds. A development build throws [E1217](../errors/E1217.md) for both; a production build draws the material at its cutoff, and the `hash` mode as a mask.

<details>
<summary>Technical details: the passes that run a masked surface function</summary>

Such a material runs its surface function as it shades and as it casts a shadow. A material that also declares a vertex offset runs it a third time, as it writes its motion. A material without a vertex offset has no motion build, so the motion pass cuts no holes of its own. A material that declares [`fn coverage`](#shadows) casts that function's shape instead, in the light's view.

Each run gets the scene camera's inputs. `fragCoord` is its pixel, `frame.resolution` is its target's size, `camera` holds its matrices and planes, and `viewDirection` points toward it. The object's matrices and the mesh's normal are the same. A shadow caster draws the triangles that face away from the light, so `frontFacing` and the side that `normal` faces are the caster's there.

</details>

A caster and a motion build bind no copy of the scene's depth. `sceneDepth` reads 0 there and `sceneDistance` the far plane, so a surface whose alpha reads either cuts another shape in those passes.

- Its shadow caster tests the surface's alpha against `alphaCutoff`. Its shadow keeps the mask's holes, and it moves with the vertex offset. The patterns of an alpha texture, such as leaves, show in the shadow.
- A material with a vertex offset has a motion build, which tests the same alpha at the same cutoff, so the motion pass cuts the same holes.
- A masked surface that tests its alpha by the hash casts a hashed shadow, and its motion keeps the same pattern.

A custom material's levels of detail fade, and so do the edges of its distance bands, as [Levels of detail](../concepts/lod.md#fading-between-levels) describes. A mask tested by the alpha hash switches its levels at once.

## Shadows

A masked custom material cuts its shadow only where its WGSL says how much of each point draws. Declare `fn coverage(input: SurfaceInput) -> f32` beside the surface function, and return the opacity of the point. The engine calls it in the material's shadow caster builds, which bind the material's uniforms, textures and row values, and drops each shadow texel under the material's `alphaCutoff`. A card that shows a baked crown therefore casts the crown's shape rather than its quad:

```ts
const card = materials.shader({
  wgsl: /* wgsl */ `
    var colour: texture_2d<f32>;

    fn coverage(input: SurfaceInput) -> f32 {
      return textureSample(colour, colourSampler, input.uv).a;
    }`,
  textures: { colour },
  alphaMode: 'mask',
  alphaCutoff: 0.5,
});
```

- A shadow map that rests does not see a coverage that changes with `frame.time` or the camera. Read a uniform that the sketch sets instead ([When a tile draws](../concepts/shadows.md#when-a-tile-draws)).
- The caster reads the coverage in the light's view, so a card that turns toward the light cuts its shadow from the side that the light sees.
- WGSL that declares a coverage function gets the caster builds, with a fragment stage on both GPU paths. A material that declares neither a vertex offset, a coverage function nor a surface alpha casts its whole shape through the engine's own depth template.
- A caster of flat geometry draws both faces. The shadow pass culls the front faces of single-sided geometry, so a flat single-sided caster is culled whole and casts nothing; such a material sets `doubleSided: true`.
- The caster tests the coverage under the material's `alphaCutoff`. So the material takes the `mask` alpha mode, or the `blend` mode with an `alphaCutoff`, which its caster tests. A development build refuses a coverage function on any other material, because its caster would drop no texel and cast the whole shape.
- A surface function moves where the sun's shadow lookup reads by setting `s.shadowOffset`, in world space relative to the point. A stand-in card sets it to the surface that the stored depth shows, so the card takes the shadow that falls on the surface it shows rather than on its own plane, and its own cast does not darken it. `defaultSurface` leaves it zero.
- `s.lampOffset` does the same for the point, spot and area lights, and moves the whole light and not only its shadow. Grass on the foot of a stone sets both to the ground beside the stone, so it takes the light and the shade of that ground. Only WGSL that names the field gets the code for it.
- `s.faceShade` lets the light fade out before the edge of the lit side, so the mesh's triangles do not show there. A normal map can light a triangle that faces away from the light. With `shadowSide: 'both'`, that triangle then lies in its own shadow, and the edge of the light looks like a saw. Set the field to 1 for such a material. `groundedMaterial` sets it. It suits smooth, even shapes, and not a sculpted stone of few triangles ([A bright line under an object](../concepts/shadows.md#a-bright-line-under-an-object)). It changes only lights that cast shadows, on objects that receive them. A material that lets light through takes no fade. Only WGSL that names the field gets the code for it.

## Relief in a surface function

The `null3d::relief` module of the [shader library](library.md) gives a flat surface deep joints from a height texture. The shader reads its own texture in its own loop, so the heights may sit in any channel, in a layer of an array texture, or come from noise. `1` is the top of the relief, where the mesh's surface lies, and `0` is its bottom.

```wgsl
#import null3d::mesh::{to_sun}
#import null3d::relief::{relief_start, relief_step, relief_at, relief_uv}
#import null3d::relief::{relief_shadow_start, relief_shadow_step, relief_shadow_at, relief_light}

struct Uniforms { depth: f32 }
var stone: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let dx = dpdx(input.uv);
    let dy = dpdy(input.uv);
    var march = relief_start(
        input.uv, dx, dy, input.normal, input.viewDirection,
        dpdx(input.relativePosition), dpdy(input.relativePosition), material.depth,
    );
    while march.steps > 0u {
        relief_step(&march, textureSampleGrad(stone, stoneSampler, relief_at(march), dx, dy).a);
    }
    var shade = relief_shadow_start(march, to_sun());
    while shade.steps > 0u {
        relief_shadow_step(&shade, textureSampleGrad(stone, stoneSampler, relief_shadow_at(shade), dx, dy).a);
    }
    s.baseColor = textureSampleGrad(stone, stoneSampler, relief_uv(march), dx, dy).rgb;
    s.sunlight = relief_light(shade);
    return s;
}
```

- `depth` is in world units. The view ray takes 9 to 30 reads, more at grazing views. The relief flattens by itself, in fewer reads, as it gets finer than two pixels. From half a pixel on, and at a depth of zero, it takes no reads.
- The second loop finds the relief's own shade under the sun, in 5 to 8 reads. Leave it out, and the joints keep the sun's light. The shade fades out as the sun sinks to the surface's plane.
- Read each map with `textureSampleGrad` and the changes of the first coordinates, as above. A plain `textureSample` in a loop does not compile. After the loops, it picks too small an image of the texture at the edges of stones.
- `s.sunlight` acts only where the sun casts shadows and the object receives them. The surface takes the smaller of it and the sun's shadow, so a shadow that crosses a joint keeps one tone.
- Mirrored, turned and stretched texture coordinates need no change.

## Snow or sand on upper faces

Snow, sand, ash and dust lie on the faces that look up, and first in the cracks. [`null3d::cover`](library.md#null3dcover) gives a surface function the share of each point that they hide, so any material takes them with no change to its mesh or its maps:

```wgsl
#import null3d::cover::{cover_normal, cover_share}

struct Uniforms {
    // The color of the snow, and how much has fallen, from 0 to 1.
    snow: vec3f,
    fallen: f32,
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // The last number is how low the point lies in the surface's own relief: 0 on a ridge, 1 in a
    // crack. An occlusion map stands in for a height map. Give 0.5 where the surface has none.
    let lies = cover_share(input.normal, input.worldPosition, material.fallen, 1.0 - s.occlusion);
    s.baseColor = mix(s.baseColor, material.snow, lies);
    s.roughness = mix(s.roughness, 0.7, lies);
    s.metalness *= 1.0 - lies;
    s.normal = cover_normal(s.normal, input.normal, lies);
    return s;
}
```

- The share follows the mesh's own normal, not the normal map's. Snow lies over small bumps and hides them, and `cover_normal` smooths the shading by the same share.
- An amount of 0 costs one comparison. Above it, a point pays for two reads of 3D noise, which breaks up the edge.
- The cover knows nothing of a roof over the point. Give a room or a cave a material with an amount of 0.
- The cover adds no height. For deep snow on a wall's top, model it.

`cover_marked` bends the normal of ground that something has pressed a mark into. The [ground marks add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/ground-marks) draws the map of depths that it reads, for feet and wheels.

## Library functions

A surface function can import the engine's [shader library](library.md), such as its noise and color functions. Import the items that you use by name:

```wgsl
#import null3d::noise::{fbm3}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let n = fbm3(input.relativePosition * 2.0, 4u) * 0.5 + 0.5;
    s.baseColor *= n;
    return s;
}
```

## Rules

Your WGSL shares one file with the engine's standard material, so a few rules apply besides the [WGSL rules for portable shaders](wgsl-rules.md):

- Do not declare a name that the engine declares. The build stops at your line when a name clashes. The names `surface`, `vertexOffset`, `lobe`, `unlit` and `coverage` are yours to declare.
- Import library items by name, as in `#import null3d::noise::{fbm3}`. An import of a whole module reserves the module's name. After `#import null3d::color`, no name in the file can be `color`.
- The engine adds WGSL after yours: the loader of your uniforms and the bindings of your textures. An `#import` line cannot bind the name of an item that this WGSL declares or uses, such as `custom_value`, `load_material_uniforms` or `custom_texture_layers`. The build stops at the import line, and at the line of your module that declares the item. Import the item under another name with `as`, or import its module and call the item by the module's name.
- The names of the parameters of that WGSL, such as `id`, stay free for imports. A letter in one of its numbers does not, such as the `u` of `0u`, because an import also reads that letter as a name.
- The WGSL cannot hold directives such as `enable`.
- Do not declare a name that ends in `Sampler` after a texture's name, such as `detailSampler` beside `detail`. The engine declares it.
- Call `dpdx`, `dpdy`, `fwidth` and `textureSample` in uniform control flow, outside branches that differ between pixels. Chrome rejects the shader otherwise.
- Pixel rows count down on WebGPU and up on WebGL2, so `dpdy` has the opposite sign on the two. A direction that you build from `dpdx` and `dpdy`, such as the frame of a normal map, needs the sign of the turn between them: `sign(dot(cross(dpdx(input.relativePosition), dpdy(input.relativePosition)), input.normal))`. Without that sign, the light falls on the wrong side of each bump. On a two-sided material, also multiply the frame by `select(-1.0, 1.0, input.frontFacing)`, because a bump on the mesh's outside is a hollow on its inside. The standard material's normal map does this for you.

<details>
<summary>Technical details: the names that the engine declares</summary>

Always declared: `SurfaceInput`, `Surface`, `VertexInput`, `surface_place`, `surface_input`, `LobeInput`, `defaultSurface`, `shade`, `light_surface`, `frame`, `camera`, `object`, `material`, `FrameValues`, `CameraValues`, `ObjectValues`, `fill_builtins`, `engine_frame`, `material_row`, `load_material_uniforms`, `custom_value`, `custom_texture_layers`, `load_custom_texture_layers`, `VertexIn`, `VertexOut`, `vs`, `fs`, `FLAT_SHADING`, `sceneDepth`, `sceneDistance`, `scene_depth_copy`, `scene_depth_texel`.

Library items that the standard material imports: `Material`, `Instance`, `InstanceIn`, `find_instance`, `clip_of`, `relative_position`, `world_normal`, `finish_material`, `finish_exposed_material`, `fogged`, `fragment_color`, `material_of`, `PbrMaterial`, `pbr_material`, `with_specular`, `dfg_lut`, `direct_light`, `indirect_diffuse`, `multiscatter_compensation`, `clustered_light`, `sun_shadow`, `srgb_to_linear`, `rough_diffuse`, `crack_light`, `bounced_occlusion`, `horizon_occlusion`, `indirect_specular`, `specular_occlusion`, `specular_aa_kernel`, `mesh_position`, `mesh_uv`, `mesh_second_uv`. In some builds also `brdf_lambert`, `f_schlick`, `multiscattering`, `rotate_2d`, `transform_point`, `fog_factor`, `linear_depth`, `orthographic_depth_to_view_z`. To use one of them, import its module and call it by its full path, such as `null3d::color::srgb_to_linear(c)`.

Added when the WGSL reads `instance` or `object.id`: `object_ids`. Added when the WGSL reads the object's matrices: `affine_matrix`, `affine_normal_matrix`.

Added when the material declares a lobe, because the lobe's loop reads them: `clustered_lobed_light`, `Reflected`, `half_vector`, `cluster_lights`, `cluster_sample`, `light_of`, `grid_word`, `KIND_RECT`, `area_light`, `AreaTerms`, `area_terms`.

</details>

When the WGSL breaks a rule, the build stops with the file, line and column of the problem, as for any WGSL in your code.

## Related pages

- [Custom shaders](../guides/custom-shaders.md): WGSL in sketch code, and how the Vite plugin compiles it.
- [Built-in shader inputs](builtins.md): `frame`, `camera`, `object` and `material`.
- [Materials](../api/materials.md): `materials.shader` and the standard options.
- [Materials and pipelines](../concepts/materials.md): why materials share shaders.
- [Shader library and imports](library.md): the functions that a surface function can import.
- [Render graph API](../api/render.md#reflection-passes): reflection passes.
