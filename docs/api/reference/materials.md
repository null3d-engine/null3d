---
id: api/reference/materials
title: "Materials: API reference"
generated: true
summary: "Every export of the Materials API, from the engine's doc comments."
---

# Materials: API reference

> [Materials](../materials.md) explains these exports. The engine's doc comments make this page.

## `AlphaMode`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

```ts
type AlphaMode = 'opaque' | 'mask' | 'hash' | 'blend';
```

How a material uses its alpha: its opacity, times its base color map's alpha, and times its mesh's vertex alpha with `vertexColors`. The `opaque` mode ignores the alpha. The `mask` mode draws nothing where the alpha falls below `alphaCutoff`, and draws the rest opaque.

The `hash` mode draws each point of the surface opaque or not at all, by a pattern that stays on the mesh. The alpha then sets how much of the surface draws. The `blend` mode blends the surface over what lies behind it. Blended objects draw after the opaque ones, farthest first.

## `Blending`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

```ts
type Blending = 'normal' | 'additive' | 'multiply' | 'weighted';
```

How a blended surface meets what lies behind it. The `normal` blending covers it as far as the alpha says. The `additive` blending adds the surface's light, for glows and fire. The `multiply` blending tints it, for stains and tinted glass. The `weighted` blending covers it as `normal` does, but blends the surfaces of this blending in any order, by a weighted average. Use it for smoke, dense particles and many overlapping panes, where sorting by object leaves surfaces in the wrong order.

## `ColorInput`

Source: [packages/engine/src/scene/color.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/color.ts).

```ts
type ColorInput = string | number | readonly [number, number, number];
```

A color: a hex string such as `'#4a8cff'` or `'#48f'`, a number such as `0x4a8cff`, or three linear components, such as `[1, 0.26, 0.05]`. Hex values are sRGB, as on the web, and the engine converts them to linear values. The color helpers, such as `color.fromHsl`, give linear components.

Most colors take components from 0 to 1. A color that is light takes them from 0 to 65504: the fog's color, the background color, a material's `emissive` and a pass's `clearColor`. So does the `color` of unlit materials, sprites, points and lines that are not `lit`. A `specularColor` takes any number from 0 to the largest 32-bit float, as glTF allows. A call throws E1204 for a component outside its range.

## `CompiledWgsl`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `CompiledWgsl`.

WGSL that the null3D Vite plugin compiled: a template literal that a `wgsl` block comment tags, or a `.wgsl` file that a module imports. TypeScript sees a tagged literal as a string, and the plugin puts the compiled WGSL in its place.

| Member | Description |
| --- | --- |
| `readonly kind: 'material' \| 'effect' \| 'toneCurve' \| 'skyLayer' \| 'shader'` | `'material'` for the functions of a custom material, `'effect'` for a custom effect, `'toneCurve'` for a custom tone curve, `'skyLayer'` for a sky layer, and `'shader'` for a whole shader. |
| `readonly meshless?: boolean` | True for a draw shader: a custom material's `@vertex` entry point takes the vertex and instance indices and no mesh attribute, and `scene.createVertexDraw` draws it from a vertex count. |

## `CustomMaterial`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

```ts
type CustomMaterial<Wgsl extends string | CompiledWgsl = string | CompiledWgsl> = Material<ShaderValues<Wgsl>, TextureChanges<Wgsl>>;
```

A custom material, which `materials.shader` makes from `Wgsl`. Its `setMaps` changes the textures that the WGSL declares.

## `DecalMode`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

```ts
type DecalMode = 'replace' | 'multiply' | 'gloss' | 'stain';
```

How a decal changes the surface under its box instead of drawing its own surface over it.

- `replace` draws the decal's own lit material over the surface, covering its color as far as
the decal's alpha says: a painted sign, a patch of mud, a scorch mark.
- `multiply` multiplies the lit surface by the decal's color and color map, unlit. The surface
keeps its own texture, light, shadows and fog; a dark color is a tint or stain that sinks into it. `color`, `map`, `opacity` and the per-instance row color mask the tint.
- `gloss` adds only the decal's specular reflection over the surface, from its `roughness`,
`metalnessRoughnessMap`, `normalMap`, `specularIntensity`, `specularColor` and `ior` values and maps. The surface keeps its color and texture, and its own gloss, with the film's sharp reflection added over it: a wet smear or a polished patch. The film is dielectric, so `color` and the map's color do not tint it; the map's alpha and `opacity` mask it.
- `stain` darkens the surface as `multiply` does and adds the `gloss` film over it, in two
draws of the same box: an oil or water stain that sinks in. Give it a dark `color` and a low `roughness`.

On the HDR color path both blends work in exposed linear light. On the 8-bit path the tint multiplies the display-encoded color and the gloss is tone mapped alone before it adds.

## `DecalOptions`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `DecalOptions`, which extends `DecalValues`, `Omit<StandardMaps, 'lightMap' | 'transmissionMap' | 'thicknessMap'>`, `MaterialName`.

Options of `materials.decal`: its values and the standard material's maps, which the decal projects along its box. The light map, the transmission and thickness maps, hex tiling and the maps of the features that a decal does not draw are ignored.

| Member | Description |
| --- | --- |
| `mode?: DecalMode` | How the decal changes the surface under it. The default, `'replace'`, draws its own lit material over the surface. `'multiply'`, `'gloss'` and `'stain'` change the surface under the decal instead, keeping its own texture: see {@link DecalMode}. The mode is fixed when the material is created, and `set` cannot change it. |

## `DecalValues`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `DecalValues`, which extends `Omit<StandardValues, 'alphaCutoff' | 'lightMapIntensity' | 'lightMapMinRadiance' | 'lightMapOffset' | 'lightMapRepeat' | 'lightMapDecode' | 'probeReflections' | 'environmentDiffuse' | 'transmission' | 'thickness' | 'dispersion' | 'attenuationColor' | 'attenuationDistance' | 'hexTiling' | 'shadowTransmission'>`.

The values of a decal material, which `set` changes at any time: the standard material's values that a decal draws, and how the decal fades. A decal ignores the material layers (clear coat, sheen, iridescence and anisotropy), the light map, the reflection probes, the light through the surface, the subsurface, the shadow transmission, the relief maps and hex tiling, so those values draw nothing and the decal's maps keep their plain reads. A decal casts no shadow.

| Member | Description |
| --- | --- |
| `angleFade?: readonly [number, number]` | The angles in radians, from the decal's direction, at which the decal starts to fade and past which it shows nothing. The direction is the +z axis of the decal's box, which points out of the surfaces that it marks. A surface at an angle past the second shows none of the decal, so the decal does not smear along walls and edges. Each angle runs from 0 to π, and the first is at most the second. The default is `[π / 3, 4π / 9]`: 60 and 80 degrees. |
| `edgeFade?: number` | The share of the box's depth, from 0 to 1, over which the decal fades out toward each end of its z axis, so a decal that reaches past a surface's edge fades rather than stops. The default is 0.2. |

## `DepthBias`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `DepthBias`.

A depth bias. It moves a surface's depth before the depth test, so a decal on a wall wins the depth test and does not fight with the wall. Negative values pull the surface toward the camera.

| Member | Description |
| --- | --- |
| `constant?: number` | Steps of the depth buffer's smallest difference. A fraction rounds to the nearest whole number, as WebGPU takes it. WebGPU takes a 32-bit whole number, so a constant past that range moves the surface as far as the end of the range does. The default is 0. |
| `slopeScale?: number` | A factor of how steeply the surface's depth changes across the screen. The default is 0. |

## `HexTiling`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `HexTiling`.

The hex-tiling settings of a standard material's maps. Hex tiling reads each map three times, through three rotated and shifted copies of the texture on a triangular lattice, and blends them so the repeat pattern of a tiled map no longer shows. Each map costs three reads in place of one while it is on.

On tiled stone, plaster and ground standard materials, set `hexTiling: true` as the default practice. Leave it off for maps whose direction must follow the mesh, such as wood grain, and for cloth weave, cutout cards, foam and decals. A material whose normal map's slot holds a height map (`bumpMap` or `displacementMap`), one with a `displacementMap` beside a `normalMap`, or one with a `lightMap`, keeps the plain read: those maps stay on the mesh's grid and cannot turn with the color pattern. So does a material whose `alphaMode` is `'mask'` or `'hash'`: its shadow reads the map once, and turned holes would not match it.

| Member | Description |
| --- | --- |
| `strength?: number` | How strongly each cell turns and shifts its copy of the map, from 0 to 1. At 0 the copies line up with the ordinary read; at 1 each cell takes a full random turn and offset. The default is 1. |
| `scale?: number` | How small the hex cells are in map coordinates, above 0: larger values make smaller, more frequent cells. The default is 1, one cell for each repeat of the map. |

## `MapChanges`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

```ts
type MapChanges = { readonly [Key in Exclude<keyof StandardMaps, 'parallax' | 'bumpMap' | 'displacementMap'> | 'lightMapDirection']?: Texture | null; };
```

The maps that `material.setMaps` changes, by the standard material's option names, with the light map's direction. A texture puts a map in place, `null` takes a map away, and a map left out stays as it is. The bump and displacement maps and parallax stay as the material was created.

## `MapUvTransforms`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

```ts
type MapUvTransforms = Partial<Record<Exclude<keyof StandardMaps, 'parallax'>, UvTransform>>;
```

Each map's own transform, by the map's option name, for the maps whose transform differs from the material's. A map without one keeps the transform that `uvTransform` gives it, or the identity. A file keeps one transform for each of its textures, so the loader places each map with its own.

## `Material`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Class `Material`.

A material: how the surfaces of the objects that use it look. `Values` are the options that `set` changes, and `Changes` the textures that `setMaps` changes.

| Member | Description |
| --- | --- |
| `readonly name: string` | The material's name: the one that its create call or its model file gave, or `material <n>`, with its number among the engine's materials. The scene's lighting report, its warnings and its errors show it. |
| `set(options: Values): void` | Changes the values that it gets and keeps the others. Every object that uses the material changes with it. Set up a material with it, and with `setUniform` change the values that a frame changes: a value that changes in every frame crosses the `setUniform` call itself, where this call reads it from a field of the options object, and a field that holds a fraction holds a copy of it of its own. Throws E1101 once the material is destroyed. |
| `setSurfaceMasks(amounts: SurfaceMaskAmounts \| false): void` | Changes the rule amounts of a standard material created with `surfaceMasks`, or turns the rules off with `false` while its mask texture still shades occlusion. A field left out keeps its amount. Throws E1108 for an amount out of 0 to 1, and a development build throws E1217 for a material created without `surfaceMasks`. Throws E1101 once the material is destroyed. |
| `setMaps(changes: Changes): void` | Changes the maps of a standard material or a decal in place. A texture sets a map, `null` takes the map away, and a map left out stays. Every object that uses the material changes with it. The material keeps its place in the engine's table of materials, so light maps for many models make no new materials. A light map with another bake's scale writes the light map strength again, as `lightMapIntensity` times the new scale. The bump map, the displacement map and parallax stay as the material was created. The maps follow the rules of `materials.standard`. A development build throws E1217 for a map that a new material with the same options would refuse, and a production build leaves it out. A development build also throws E1217 for a map of a layer that the material was created without, and for a normal map on a material created with a bump map. A production build keeps the old map there. Materials of other kinds, besides custom materials, keep the textures that they were created with, and a development build throws E1217 for them. Throws E1101 once the material is destroyed. On a custom material, `setMaps` changes the textures that the WGSL declares, by name. A texture replaces the texture of that name, `null` takes it away, so the shader samples white, and a texture left out stays. The material keeps its shaders, so nothing compiles again. The textures follow the rules of the `textures` option. The call checks every texture before it changes any. It throws E1216 for a name that the WGSL does not declare, and for a value that is not a texture of the layers that the declaration takes. It throws E1101 for a destroyed texture, and a development build throws E1103 for a texture of another engine. Call it when a texture that the material samples goes away and a new one takes its place, such as `wind.field.texture` after a preset change. A call that changes a texture builds the draw tables again, so do not change a texture in every frame. On a custom material, a call with the textures that it has does nothing. |
| `setUniform<Name extends keyof Values & string>(name: Name, value: NonNullable<Values[Name]>): void` | Changes one value by name, and keeps the others: a number, such as `roughness`, `opacity` or `emissiveIntensity`, or a color, such as `color`, `emissive` or `sheenColor`. It allocates nothing, so a sketch can change a value in every frame. Every object that uses the material changes with it. On a custom material it also changes one of the WGSL's uniforms, by its name in `struct Uniforms`. Throws E1101 once the material is destroyed, and E1216 for a name that it does not take, or a value of another kind than the uniform takes: a value that takes more than one parameter, as the texture transform, the normal scales, the angle fade and the index of refraction do, goes through `set`. |
| `setSwaySpeed(flat: number, perScale = 0): void` | Tells the engine the most that the material's vertex offset moves any vertex in a second now, in meters: `flat` for every copy, and `perScale` more for each unit of a copy's own scale, for an offset that grows with the copy. The far shadow maps of the sun then keep their turns while the material's casters sway, and draw sooner only when a shadow may have moved by a texel of the map. A material that never gives a speed makes them draw in every frame, as an object that travels does. Call it whenever the speed changes, such as each frame in a wind that rises and falls; it allocates nothing. The grass add-on calls it for its own material. |
| `destroy(): void` | Destroys the material. Objects and instance batches that still use it draw nothing until `setMaterial` gives them another material. Its place in the engine's table of materials goes to the next material at once when nothing uses it, and otherwise when the last object, batch, level or override that uses it lets it go. When the last material of a custom material's WGSL goes, the engine frees that WGSL's pipelines. The material's textures stay, so destroy them apart. Later calls on the material, and calls that pass it, throw E1101. |

## `MaterialFeatures`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `MaterialFeatures`.

The options that choose how a material's shader and pipeline draw it. They are fixed when the material is created, as most of them would need a new pipeline.

| Member | Description |
| --- | --- |
| `doubleSided?: boolean` | Draws both faces of each triangle. Back faces light as if they faced the camera. The default is false. |
| `shadowSide?: ShadowSide` | Which faces cast shadows. The default, `'auto'`, casts the faces that point away from the light, or both faces of a double-sided material. `'both'` casts both faces, moved a little away from the light, for ground that is an open sheet or has hills: its sunny slopes then cast too, so no light shows through a hill when the sun is low. |
| `vertexColors?: boolean` | Multiplies the base color by the mesh's vertex colors, and the alpha by their alpha, on meshes that have them. The default is false. |
| `fog?: boolean` | Takes the scene's fog. False keeps the material's color at every distance. The default is true. |
| `toneMapped?: boolean` | False keeps the color as the display shows it. The tone curve leaves it alone: the 8-bit path decides that in the shader of the material's own build, and the HDR path's final pass reads a mask of these surfaces and skips the curve where one draws. A blended surface keeps the curve on the HDR path, since a blended pixel mixes two surfaces. The vignette and the sRGB encoding still apply, and the exposure already scales the material's colors, so the color shows brighter than the same color tone mapped. The default is true. |
| `alphaMode?: AlphaMode` | How the material uses its alpha. The default is `opaque`. |
| `alphaToCoverage?: boolean \| 'centered' \| 'three'` | With the `mask` alpha mode, smooths the cut edges with MSAA: the alpha fades over about one pixel, and covers that share of the pixel. The default, `'centered'`, centers the fade on the cutoff, so each pixel covers what a cut at the cutoff keeps, on average: a far surface whose alpha changes within each pixel, such as a far crown's leaves, keeps the cover that it has near. `'three'` fades from `alphaCutoff` up instead, as three.js does, which only takes coverage away and thins a far surface as it shrinks; use it to match three.js on a scene that is compared with it. True centers the fade too. Without MSAA the mask cuts as without it. False gives hard cut edges. A custom material takes it where its WGSL sets or reads the surface's `alpha`, and a development build throws E1217 otherwise. |
| `forceSinglePass?: boolean` | With the `blend` alpha mode and `doubleSided`, draws both faces in one draw, in the mesh's order. By default such a surface draws its back faces first and then its front faces, so its near side always covers its far side. The default is false. |
| `blending?: Blending` | With the `blend` alpha mode, how the surface meets what lies behind it. The default is `normal`. |
| `depthWrite?: boolean` | False to write no depth, so the surface hides nothing behind it. The default is true. |
| `depthTest?: boolean` | False to draw the surface whatever lies in front of it. It then writes no depth either. The default is true. |
| `colorWrite?: boolean` | False to write no color, so the surface shows nothing itself and hides what lies behind it by the depth it writes. Its objects draw before the opaque objects that write color, so nothing behind it shows through. With the `mask` or `hash` alpha mode, the parts that the alpha drops write no depth either, so the surface cuts a shape out of the space it holds. A blended surface keeps its place among the blended objects, which `setRenderOrder` orders. The default is true. |
| `depthBias?: DepthBias` | Moves the surface's depth before the depth test. The default is no bias. |
| `wireframe?: boolean` | Draws the edges of each triangle as lines one pixel wide, with the material's own shading. Edges that two triangles share draw twice. Its shadows draw lines too. Flat shading and bump maps have no effect on it. The default is false. |

## `MaterialName`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `MaterialName`.

The name that a material's create call can give it.

| Member | Description |
| --- | --- |
| `name?: string` | The material's name, which `material.name` gives, and which the scene's lighting report, its warnings and its errors show. It is fixed when the material is created. A material without one is named `material <n>`, with its number among the engine's materials. |

## `MaterialOptions`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `MaterialOptions`.

Options every material takes.

| Member | Description |
| --- | --- |
| `color?: ColorInput` | The base color: a hex string or a number in sRGB, or three linear components from 0 to 1. |
| `opacity?: number` | How opaque the surface is, from 0 to 1. The default is 1. It is part of the alpha, which the `mask` alpha mode tests and the `blend` alpha mode blends with. The `opaque` alpha mode ignores it. |
| `alphaCutoff?: number` | The alpha below which a masked surface draws nothing, from 0 to 1, and the cutoff that a blended surface's shadow caster tests where its WGSL declares `coverage`. The default is 0.5, as in glTF. |

## `Materials`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Class `Materials`.

Material factories. The standard material follows glTF's metallic-roughness model and shades with a GGX highlight and diffuse light that turns flat and dry as the roughness rises. The unlit material shows its color whatever the lights. The shadow-catcher material shows only the main directional light's shadows.

| Member | Description |
| --- | --- |
| `standard(options: StandardOptions = {}): Material<StandardValues>` | A lit material with glTF's metallic-roughness model. |
| `decal(options: DecalOptions = {}): Material<DecalValues>` | A decal's material: the standard material, projected onto every opaque surface inside the box of each object that it draws. Give it to a mesh of `geometry.box()`: the object's position, rotation and scale place the box, and the material's maps stretch over the box's x and y sides, seen along its z axis. With the default `mode` of `'replace'`, the surfaces inside take its color, roughness, metalness, normal map and emissive light, lit by the scene's lights, and blend with them as far as its alpha says. With `mode` `'multiply'`, `'gloss'` or `'stain'`, the decal changes the surface under it instead, keeping the surface's own texture: see {@link DecalMode}. A decal draws after the opaque objects, and marks no blended surface. It casts no shadow, so it takes no `shadowTransmission` color. |
| `unlit(options: UnlitOptions = {}): Material<UnlitValues>` | A material that ignores lights and shows its color unlit. The exposure and the tone mapping still apply to it. |
| `shadowCatcher(options: ShadowCatcherOptions = {}): Material<ShadowCatcherValues>` | A material that draws only the shadows that fall on it: its `color` where the main directional light's shadow falls, and nothing where the light reaches it, at `opacity`. The mesh must receive shadows (`setReceiveShadows(true)`). Every shadow that falls on the surface comes from the main directional light; point and spot lights cast none onto it. The default color is black. The material blends, so it draws in the transparent pass after the opaque objects, and the scene's fog leaves it alone. It takes no texture maps. |
| `shader<const Wgsl extends string \| CompiledWgsl>(options: ShaderOptions<Wgsl>): CustomMaterial<Wgsl>` | A custom material: the standard material with a surface function in WGSL, which changes how each pixel of the surface looks before the engine lights it, or a full shader of your own. It takes every option of `materials.standard` but the texture maps, the first values of the uniforms that its WGSL declares, and the textures that its WGSL samples, a texture of several layers among them for a declaration of a texture array. `set` changes the standard values and the uniforms, and `setMaps` the textures. Meshes need texture coordinates to draw with a surface function, and the attributes that a full shader reads. Throws E1215 for WGSL that the null3D Vite plugin did not compile, and for a whole shader whose `@vertex` entry point takes no `InstanceIn`. Throws E1216 for a uniform or a texture that the WGSL does not declare, for a value of the wrong kind, and for a uniform named as a standard value, such as `color`. Throws E1101 for a destroyed texture. A development build throws E1103 for a texture of another engine. It also throws E1217 for the `hash` alpha mode and for `alphaToCoverage` where the WGSL never sets or reads the surface's `alpha`: only WGSL that does has the builds that cut the material's shape, and its shadow caster and motion build test that alpha. It also throws E1217 for `transmission` where the WGSL never sets the surface's `transmission`, and for `diffuseTransmission` where it never names the surface's `diffuseTransmission` or `diffuseTransmissionColor`: only WGSL that does has the builds that let light through. It also throws E1217 for `hexTiling`, which reads the standard material's maps; custom materials take no standard maps. When TypeScript can see the WGSL, a wrong name or a value of the wrong kind also fails the type check. |

## `ShaderOptions`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `ShaderOptions`, which extends `StandardBaseOptions`.

Options of `materials.shader`: the material's WGSL, the first values of its uniforms, and the textures that its WGSL samples. It also takes every option of `materials.standard` but the texture maps. `defaultSurface` applies the standard values. Custom materials take no standard maps, so the values of maps have no effect on them. `Wgsl` is the type of the material's WGSL. It gives the names and types of the uniforms, and the names of the textures.

| Member | Description |
| --- | --- |
| `wgsl: Wgsl` | The material's WGSL, compiled by the null3D Vite plugin. It declares `fn surface(input: SurfaceInput) -> Surface`, which the engine calls for each pixel, and which can start from `defaultSurface(input)`. The engine lights the surface that it returns. It can declare `struct Uniforms`, whose fields the surface function reads from `material`, `fn vertexOffset`, which moves the mesh's vertices, and `fn lobe(input: LobeInput) -> vec3f`, which adds specular for the main directional light and each point and spot light beside the base lobe. It can also declare `fn coverage`, which cuts a masked shadow, and `fn unlit` in place of `surface`, for a surface that shows its own color. A full shader has a `@vertex` entry point that takes an `InstanceIn`, and a `@fragment` one, instead. Materials made from the same WGSL share their shader. |
| `uniforms?: NoInfer<[keyof UniformValues<Wgsl>] extends [never] ? { readonly [name: string]: never; } : UniformValues<Wgsl>>` | The first value of each uniform, by name. A uniform without one starts at 0. When TypeScript can see the WGSL's uniforms, a name that the WGSL does not declare fails the type check, and WGSL without uniforms takes none. |
| `textures?: NoInfer<TextureValues<Wgsl>>` | The texture of each `var name: texture_2d<f32>;` or `var name: texture_2d_array<f32>;` that the WGSL declares, by name. The WGSL samples a 2D texture as `textureSample(name, nameSampler, uv)`, with the sampler of the texture's `wrap` and `filter` options, and a texture array as `textureSample(name, nameSampler, uv, layer)`, where it picks the layer of a texture of several layers. A texture samples as white until its image is on the GPU, and a declared texture without one stays white. The material's `setMaps` changes them later. When TypeScript can see the WGSL, a name that it does not declare fails the type check. |
| `sceneInputs?: readonly SceneInput[]` | The scene inputs that the material's surface function reads. Custom materials read `'sceneDepth'` alone; the other scene inputs throw E1217. The WGSL calls `sceneDepth(uv)` or `sceneDistance(uv)`, and the engine binds the copy of the opaque scene's depth. A material that declares it draws after that copy exists, so it reads it in the transparent pass; a surface that draws earlier reads 0, the far plane. A material that declares it samples at most six textures of its own, as every custom material does. The copy binds in a group of its own, so it takes none of the maps' slots, under WebGPU's limit of sixteen sampled textures in the fragment stage. The engine checks that the declaration and the WGSL agree. |
| `castsStill?: boolean` | True when the vertex offset follows the view that draws the object and nothing else moves it, as a card that turns toward the camera does. A caster that only shadow passes draw then holds the shadow that the light's layer drew until the light turns, so the far shadow cascades stay cached. A new value of one of the material's uniforms still draws that shadow again. Leave it out for an offset that moves with time, such as wind: the shadow of such a caster follows it, and a far cascade draws again in every frame, or as seldom as the speed given to `setSwaySpeed` allows. |
| `swayDistance?: number` | How far from the camera the vertex offset moves, in meters, for an offset that fades out with distance such as wind. The material's WGSL fades its offset to nothing by this distance, and the engine counts a caster of the material as moving only while its bounding sphere reaches within it, so a far shadow cascade that only the sway reaches keeps the layer it holds. Zero, the default, moves the offset at every distance, as an offset that follows time alone does. |
| `discards?: boolean` | False when no pixel of this material reaches the WGSL's `discard`, as in a solid part that shares its WGSL with cut-out parts. Its surfaces then draw in the depth prepass. By default the surfaces of WGSL that discards pixels stay out of the prepass, whose depth would fill their holes. The same holds for WGSL that writes its own depth or sample mask, so give false only to a material that does neither. A pixel that a material with false still discards stays black. |

## `ShaderValues`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

```ts
type ShaderValues<Wgsl = string | CompiledWgsl> = [Wgsl] extends [unknown] ? Omit<StandardValues, MapValues> & (string extends keyof UniformValues<Wgsl> ? { readonly [name: string]: boolean | UniformValue | StandardWetness | undefined; } : UniformValues<Wgsl>) : never;
```

The values of a custom material, which `set` changes at any time: the standard values but those of maps and of anisotropy, and the uniforms that its WGSL's `struct Uniforms` declares, by name. `Wgsl` is the type of the material's WGSL, which gives the uniforms' names and types, as `WgslUniforms` says. WGSL whose uniforms TypeScript cannot see takes any name, and a boolean too, as `probeReflections` takes one.

## `ShadowCatcherOptions`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `ShadowCatcherOptions`, which extends `ShadowCatcherValues`, `MaterialName`.

Options of `materials.shadowCatcher`, a material that draws only the shadows that fall on it.

| Member | Description |
| --- | --- |
| `doubleSided?: boolean` | Draws both faces of each triangle. Back faces light as if they faced the camera. The default is false. |
| `depthWrite?: boolean` | False to write no depth, so the surface hides nothing behind it. The default is true. |

## `ShadowCatcherValues`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `ShadowCatcherValues`, which extends `MaterialOptions`.

The values of a shadow-catcher material, which `set` changes at any time.

## `ShadowSide`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

```ts
type ShadowSide = 'auto' | 'both';
```

Which faces of a material cast shadows: `'auto'` for the faces that its other options pick, or `'both'`.

## `StandardBaseOptions`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `StandardBaseOptions`, which extends `StandardValues`, `MaterialFeatures`, `MaterialName`.

The options of `materials.standard` besides its texture maps. Custom materials take them too.

| Member | Description |
| --- | --- |
| `flatShading?: boolean` | Lights each triangle with one normal, the normal of its face, so the mesh looks faceted. It is fixed when the material is created. The default is false. |
| `lightMapDirection?: Texture` | The direction of the light that a directional light map stores at each texel, in linear color: red, green and blue map the direction's x, y and z from -1 to 1. A normal map then bends the light that the bake stored, instead of lighting it evenly. Give the texture that `assets.loadLightMap` returns beside the radiance, which is the light map's own texture with the direction in its second mip level: the engine reads that level through the light map's binding. A distinct texture keeps the layer path, where both share one size, format and color space. Needs a `lightMap`. |
| `contactShadows?: boolean` | Takes the main directional light's contact shadows. False leaves them off this surface, which keeps the shadow map's shadows. Set it on thin surfaces that crowd together or sway, such as grass blades and leaf cards: the contact shadows take each blade for a solid wall, so they darken such surfaces and flicker as they move. The surfaces under them keep their contact shadows. It is fixed when the material is created. The default is true. |

## `StandardMaps`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `StandardMaps`.

The texture maps of a standard material. `material.setMaps` changes them in place after the material is created, apart from the bump and displacement maps and parallax, which stay as the material was created. A map reads the texture coordinates that its texture's `uvSet` names, through its own transform where `mapUvTransforms` gives it one and the material's `uvTransform` otherwise. Meshes need texture coordinates to show maps, and the material draws without a map until its texture's image is on the GPU.

| Member | Description |
| --- | --- |
| `map?: Texture` | The base color map, in sRGB. Its color multiplies `color`. |
| `metalnessRoughnessMap?: Texture` | Roughness in green and metalness in blue, as glTF packs them, in linear color. They multiply `roughness` and `metalness`. |
| `normalMap?: Texture` | Normals in tangent space, in linear color, which `normalScale` scales. |
| `bumpMap?: Texture` | Heights in red, in linear color, which bend the normals by the change of the height from one pixel to the next, times `bumpScale`. A normal map wins over it, and so does a wireframe. |
| `displacementMap?: Texture` | Heights in red, in linear color, which move each vertex along its normal by `displacementScale` and `displacementBias`. Shadows and the depth prepass follow the moved vertices, and culling grows each object's bounds to hold them. Without a normal or bump map, the map's slope also bends the normals, so the light follows the new shape. The vertex shader reads the map at its full size, so the mesh needs vertices about as dense as the detail it should show. Raycasts, outlines and debug views see the mesh before it moves. |
| `parallax?: boolean` | With a `displacementMap`, also shifts where each pixel reads the maps, by parallax occlusion mapping: relief finer than the mesh's vertices hides and shows the surface behind it as the view turns. It costs a dozen or more texture reads per pixel, so the quality presets may turn it off. Only opaque and masked surfaces take it. The default is false. |
| `aoMap?: Texture` | Ambient occlusion in red, in linear color, which darkens ambient light. With `aoMapDirectIntensity`, it also keeps direct light out of small cracks and joints. |
| `emissiveMap?: Texture` | The emissive color map, in sRGB. Its color multiplies `emissive`. |
| `lightMap?: Texture` | Baked light, added to the ambient light. Light maps usually use the second coordinates. |
| `specularIntensityMap?: Texture` | The specular intensity in alpha, in linear color. Its alpha multiplies `specularIntensity`. |
| `specularColorMap?: Texture` | The specular color, in sRGB. Its color multiplies `specularColor`. |
| `diffuseTransmissionMap?: Texture` | The diffuse transmission in alpha, in linear color. Its alpha multiplies `diffuseTransmission`. Only a material created with `diffuseTransmission` takes it, and such a material takes no specular maps. |
| `diffuseTransmissionColorMap?: Texture` | The diffuse transmission color, in sRGB. Its color multiplies `diffuseTransmissionColor`. Only a material created with `diffuseTransmission` takes it, and such a material takes no specular maps. |
| `transmissionMap?: Texture` | The share of the light behind the surface that passes through it, in red, in linear color. Its red multiplies `transmission`. Only a material created with `transmission` takes it. It keeps a row slot of its own and samples the specular intensity map's texture array at its own layer, so a specular intensity map may draw beside it when the two textures share an array. A material with layers keeps it unless a layer map fills that slot: a clear coat's normal map and iridescence's thickness map do. |
| `thicknessMap?: Texture` | The thickness of the volume under the surface, in green, in linear color. Its green multiplies `thickness`. Only a material created with `transmission` takes it. It keeps a row slot of its own and samples the specular color map's texture array at its own layer, so it takes no specular color map, whose sRGB texture never shares that array. A material with layers keeps it unless a layer map fills that slot: the sheen's maps and an anisotropy map do. |
| `clearcoatMap?: Texture` | The clear coat in red, in linear color, which multiplies `clearcoat`. A material with a clear coat or a sheen takes no light map and no specular maps, since its layers' maps take their places. |
| `clearcoatRoughnessMap?: Texture` | The clear coat's roughness in green, in linear color, which multiplies `clearcoatRoughness`. With `clearcoatMap`, it is the same texture, as glTF packs them. |
| `clearcoatNormalMap?: Texture` | The clear coat's normals in tangent space, in linear color, which `clearcoatNormalScale` scales. |
| `sheenColorMap?: Texture` | The sheen color, in sRGB, whose color multiplies `sheenColor`. |
| `sheenRoughnessMap?: Texture` | The sheen's roughness in alpha, which multiplies `sheenRoughness`. With `sheenColorMap`, it is the same texture, as glTF packs them: an sRGB texture keeps its alpha linear. |
| `iridescenceMap?: Texture` | How much of the thin film's reflection shows, in red, in linear color, which multiplies `iridescence`. A material with iridescence or anisotropy takes no light map and no specular maps, since its maps take their places. |
| `iridescenceThicknessMap?: Texture` | The film's thickness in green, in linear color, which mixes `iridescenceThicknessRange`. A material with both iridescence maps takes no light map and no specular maps. |
| `anisotropyMap?: Texture` | The anisotropy's direction in red and green and its strength in blue, in linear color: red and green are a direction in the tangent plane, and blue multiplies `anisotropy`. A material with it takes no light map, no specular maps and no clear coat or sheen map. |

## `StandardOptions`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `StandardOptions`, which extends `StandardBaseOptions`, `StandardMaps`.

Options of `materials.standard`.

| Member | Description |
| --- | --- |
| `readonly surfaceMasks?: SurfaceMaskOptions` | The shared surface masks: one RGBA8 map with ambient occlusion in red, signed curvature in green, porosity in blue and lowness in alpha, and the amounts of the moss, dirt, rust and wear rules. It fills the occlusion map slot, so a material gives either `aoMap` or `surfaceMasks`. Without `surfaceMasks` the material draws as before. Throws E1217 for a material that gives both. |

## `StandardValues`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `StandardValues`, which extends `MaterialOptions`.

The values of a standard material, which `set` changes at any time.

| Member | Description |
| --- | --- |
| `metalness?: number` | How much the surface acts like a metal, from 0 to 1. The default is 0. |
| `roughness?: number` | How rough the surface is, from 0 (a mirror) to 1 (fully matte). The default is 1. |
| `wetness?: StandardWetness` | Rain-wetness and a waterline band on the surface, for wet stone, wood, metal or paint beyond the ground. See [Wetness and waterlines](../materials.md#wetness-and-waterlines). The default is dry, with no water line. A `set` call replaces the whole object with the defaults of the fields that it leaves out. A custom surface function's returned surface takes the wetness after the function returns. |
| `emissive?: ColorInput` | The color the surface gives off without any light, in the forms that `color` takes. Its linear components run from 0 to 65504. The default is black, which gives off nothing. |
| `emissiveIntensity?: number` | The factor of the emissive color: 0 or more. The default is 1. |
| `normalScale?: readonly [number, number]` | How strongly the normal map bends normals along u and along v. The default is `[1, 1]`, and negative values flip a direction. |
| `bumpScale?: number` | How strongly the bump map bends normals: the change of its red channel from one pixel to the next times this. Negative values turn bumps into dents. The default is 1. |
| `displacementScale?: number` | How far the displacement map's white moves each vertex along its normal, in the mesh's units. The default is 1. |
| `displacementBias?: number` | How far the displacement map moves every vertex along its normal, added to its texel's share of `displacementScale`, in the mesh's units. The default is 0. |
| `aoMapIntensity?: number` | How much the occlusion map darkens ambient light, 0 or more. The default is 1. |
| `aoMapDirectIntensity?: number` | How much the occlusion map also keeps direct light out of the cracks and joints that are too small for a shadow map, from 0 to 1. The default is 0, as glTF has it: the map then darkens ambient light alone. Set 1 for scanned stone, wood and ground. |
| `lightMapIntensity?: number` | The factor of the light map's light: 0 or more. The default is 1. A baked light map's scale multiplies it where the shader reads it. |
| `lightMapMinRadiance?: number` | The least light that a light map's texels draw, in the units of the file's decoded light: linear, 0 or more, and 0 by default. Every texel below it draws this value, before `lightMapIntensity` and the direction's weight. A bake should lift its own darkest texels; this is the renderer's guarantee for a map that cannot be baked again. It applies only above 0, so a half-float map's small negative texels draw as they do without it. |
| `lightMapOffset?: readonly [number, number]` | Where a light map's texture coordinates start: the engine adds it to the coordinates after `lightMapRepeat` scales them. A bake places each light map on a mesh with its own scale and offset, apart from the other maps. It takes two numbers. The default leaves the coordinates alone. |
| `lightMapRepeat?: readonly [number, number]` | How a light map's texture coordinates stretch: the engine multiplies the coordinates by it. It takes two numbers. The default is `[1, 1]`. |
| `lightMapDecode?: 'srgb' \| 'rgbm'` | How the engine reads the light map's texels: `srgb` (the default) takes the texture as sRGB color, which the sampler turns linear, or `rgbm` multiplies each texel's color by its alpha times 8 and then decodes it as sRGB, as Needle's viewer reads its light maps. With `rgbm`, give a texture in linear color, whose raw bytes the shader decodes. A light map of the other kind that `setMaps` gives needs this value changed with it. |
| `ior?: number` | The index of refraction of the surface's non-metallic part, 1 or more. It sets how much light the surface reflects when seen head on: `((ior - 1) / (ior + 1))^2`. The default is 1.5, which reflects 4%, as glTF's metallic-roughness model does. |
| `specularIntensity?: number` | The strength of the specular reflection of the surface's non-metallic part, from 0 to 1. It scales the reflection at every angle, so 0 leaves only diffuse light. Metals ignore it. The default is 1. |
| `specularColor?: ColorInput` | The color that tints the specular reflection of the surface's non-metallic part when seen head on. At grazing angles the reflection stays white, and metals ignore it. It takes the forms that `color` takes, and its three linear components may also exceed 1, as glTF allows, to reflect more than the index of refraction gives, up to all the light. The default is white. |
| `envIntensity?: number` | The factor of the light around the surface, 0 or more: the scene environment's light and the reflection probes' light, their reflections and their diffuse light alike. It multiplies the intensity that `scene.setEnvironment` gives. It does not scale the light probe grid. The default is 1. |
| `probeReflections?: boolean` | True, the default, takes the light of the scene's reflection probes where the surface lies in their boxes: their reflections and their diffuse light. False leaves the surface the environment's light alone, for a surface that should not show a room's reflection, such as a matte painted panel. |
| `environmentDiffuse?: boolean` | True, the default, takes the diffuse light of the environment, the reflection probes and the light probe grid, as three.js does. False drops that diffuse light and keeps their reflection, for a surface whose light map already holds the light of the room: the map then gives its diffuse light alone, and a room's probe still gives it a gloss. It keeps the screen-space bounce light, which `quality.set({ bounceRays: 0 })` turns off. |
| `uvTransform?: UvTransform` | Where the maps sit on the texture coordinates. The default leaves them as they are. |
| `mapUvTransforms?: MapUvTransforms` | Each map's own transform, for the maps whose transform differs from `uvTransform`. A file keeps one transform for each of its textures, so the loader places each map with its own. |
| `transmission?: number` | How much of the light behind the surface passes through it, from 0 to 1, for glass and clear water. That share of the diffuse light becomes the light from behind, and the reflections stay. Roughness blurs what shows through. Give it when you create the material, even as 0, to change it later. A material created without it lets no light through. Such a material draws after the opaque objects, with the blended ones, and only opaque objects show through it. It takes the `opaque`, `mask` or `blend` alpha mode. A mask decides which pixels draw, and the light from behind fills the pixels that remain. The default is 0. |
| `thickness?: number` | The thickness of the volume under the surface, in the mesh's own units, 0 or more. Light that passes through bends by `ior` over this distance, and the volume's color absorbs part of it. 0 is a thin wall, which bends no light. The default is 0. |
| `attenuationColor?: ColorInput` | The color that white light takes after it travels `attenuationDistance` through the volume, in the forms that `color` takes. The default is white, which absorbs nothing. |
| `attenuationDistance?: number` | The distance in world units over which light in the volume takes `attenuationColor`, above 0. `Infinity` absorbs nothing. The default is `Infinity`. |
| `dispersion?: number` | The strength of the volume's dispersion, 0 or more, as glTF's `KHR_materials_dispersion` gives it: 20 divided by the Abbe number, so a diamond's 0.36 is weak and rutile's 2.04 is strong. The light from behind bends by a slightly different index of refraction for each color, so a prism or a gem separates it into colors at its edges. 0 bends every color alike. It shows only with `transmission`, and the default is 0. |
| `diffuseTransmission?: number` | How much of the surface's diffuse light passes through it to its other side, from 0 to 1, as glTF's `KHR_materials_diffuse_transmission` gives it. Light that reaches the back, such as the sun behind a leaf, a petal or an ear, then shows on the front through `diffuseTransmissionColor`, and the front keeps the rest of its diffuse light. Shadows fall on that light too. Give it when you create the material, even as 0, to change it later. A material created without it lets no light through to its other side. Over `thickness`, the volume's `attenuationColor` tints the light. `transmission` wins where a material has both. The default is 0. |
| `diffuseTransmissionColor?: ColorInput` | The color that tints the light that passes through to the surface's other side, in the forms that `color` takes. The base color does not tint it, as glTF says, so give a leaf its green here. In a batch with colors, each instance's color tints it too. The default is white. |
| `shadowTransmission?: ColorInput` | The linear color that tints the light a shadow that this material casts lets through, in the forms that `color` takes. A pane of stained glass or a sheet of thin cloth passes part of the light through, so the shadow behind it takes the transmitted color: red glass casts a red shadow, and a black value lets no light through, leaving the shadow dark as without it. Over `thickness`, the volume's `attenuationColor` and `attenuationDistance` absorb part of the light by Beer's law. Only the color is read, and the value is zero by default, so a material without it casts an ordinary gray shadow. Give it in `set`, `setUniform` or when you create the material to change the tint later. |
| `subsurfaceRadius?: number` | How far light spreads under the surface before it leaves it, in world units taken as meters, 0 or more, as in skin, wax or marble. On High and Ultra a subsurface blur spreads the surface's diffuse light over this distance, so the edges of its shadows and the detail of its maps soften; where that blur is off, on Low and Medium and on phones at those presets, a pre-integrated lookup softens the terminator and wraps light around curved surfaces, redder where a channel's share of the radius is larger. Highlights stay sharp either way. Skin takes about 0.01. Give it when you create the material, even as 0, to change it later. A material created without it draws neither form. The blur draws where the quality setting `subsurfaceSamples` gives it taps, on the HDR path. Materials that blend or let light through take neither form. The default is 0. |
| `subsurfaceColor?: ColorInput` | How far each color channel's light spreads, as a share of `subsurfaceRadius`, in the forms that `color` takes: each linear channel is its share. Skin's red light spreads furthest, so it takes about `[1, 0.4, 0.25]`. The default is white, which spreads every channel as far. |
| `clearcoat?: number` | How much of a clear coat covers the surface, from 0 to 1: a thin, shiny layer, as on car paint, varnish or a wet stone, with its own highlights and reflection. It dims what lies below it where it reflects light. Give it, or another option of a clear coat or a sheen, when you create the material, to change it later. The default is 0. |
| `clearcoatRoughness?: number` | How rough the clear coat is, from 0 (a mirror) to 1. The default is 0. |
| `clearcoatNormalScale?: readonly [number, number]` | How strongly the coat normal map bends the coat's normals along u and along v. The default is `[1, 1]`, and negative values flip a direction. |
| `sheenColor?: ColorInput` | The color of a sheen, the soft glow at grazing angles of velvet, cloth and fuzz, in the forms that `color` takes. The color alone sets the sheen's strength, so black gives none. Give it, or another option of a clear coat or a sheen, when you create the material, to change it later. The default is black. |
| `sheenRoughness?: number` | How rough the sheen is, from 0 to 1: rougher sheens spread wider. The default is 1. |
| `iridescence?: number` | How much a thin film above the surface tints its reflection, from 0 to 1: soap bubbles, oil and beetle shells show the colors of the film's thickness. Give it, or another option of iridescence, when you create the material, to change it later. The default is 0. |
| `iridescenceIor?: number` | The thin film's index of refraction, 1 or more: 1 makes the film reflect as the surface does, and a value near 2 shows its colors most strongly. The default is 1.3. |
| `iridescenceThicknessRange?: readonly [number, number]` | The thinnest and thickest parts of the film, in nanometers: the map's green channel mixes between them. The default is `[100, 400]`. |
| `anisotropy?: number` | How far the specular reflection stretches along one direction of the surface, from 0 (round) to 1: brushed metal shows a highlight across its grooves rather than around. A material with a map takes the stretch's direction from the mesh's tangents or from the map's coordinates; a material without one takes a frame square to the surface. Give it, or `anisotropyRotation`, when you create the material, to change it later. The default is 0. |
| `anisotropyRotation?: number` | The direction along which the reflection stretches, in radians from the surface's tangent. The default is 0. |
| `hexTiling?: boolean \| HexTiling` | True to read each of the material's maps through hex tiling, or the hex-tiling settings. The engine's default is false, which reads each map once, so directional and cutout maps keep their own grid. For tiled stone, plaster and ground standard materials, `hexTiling: true` is the default practice; leave it off for directional maps, cloth weave, cutout cards, foam and decals. A material with `bumpMap`, `displacementMap` (also beside a `normalMap`) or `lightMap` keeps the plain read while hex tiling is set, because those maps stay on the mesh's grid, and so does one whose `alphaMode` is `'mask'` or `'hash'`. Each active map costs three reads in place of one; `false` or a strength of 0 restores the ordinary picture. Change it later with `set`. |

## `StandardWetness`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `StandardWetness`.

Wetness on a standard material: rain or water darkens porous surfaces, lowers their roughness without ever raising it, and keeps their texture. A water level soaks everything at or below it and damps a band above it. A surface's wetness is the greater of `amount` and the waterline band's. All materials keep their texture; the normal map keeps its relief. A custom surface function's returned surface takes the wetness after the function returns.

| Member | Description |
| --- | --- |
| `amount?: number` | How wet the surface is away from any water level, from 0 (dry) to 1 (soaked). The default is 0. Rain or a wet scene can set it at run time, and the weather add-on writes it from its look. |
| `waterLevel?: number` | The world height of a water surface. Every part of the material at or below it is soaked, and the parts above it dry over `band` world units, with a noise that moves the upper edge and leaves the water line alone. Leave it out for no water line. |
| `band?: number` | The world units above `waterLevel` over which the damp surface dries. It must be above 0. The default is 1.5. |
| `porosity?: number` | How much water darkens the surface's color, from 0 (a glazed or polished surface that barely darkens) to 1 (porous stone or bare wood). The film still lowers roughness at 0. The default comes from the material itself: its roughness times 1 minus its metalness, read per pixel after its maps. |
| `roughness?: number` | The perceptual roughness of the soaked surface, from 0 to 1. The default is 0.16. Wet rock and wood keep a satin film rather than a mirror, so the surface does not look plastic. A surface already smoother than this keeps its roughness. |

## `SurfaceMaskAmounts`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `SurfaceMaskAmounts`.

The surfaces' shared mask rules: moss on top, dirt low, rust down vertical porous faces and wear on convex edges. The texture packs the bake's channels in one RGBA8 linear map, stored in the occlusion map slot: red is ambient occlusion, green signed curvature (0.5 flat, above convex edges, below cavities), blue porosity and alpha lowness from the top of the mesh to its bottom. The rules run before lighting on WebGPU, compatibility mode and WebGL2.

| Member | Description |
| --- | --- |
| `readonly moss?: number` | The share of moss on top faces, 0 to 1. It is 0.6 by default. |
| `readonly dirt?: number` | The share of dirt low and in cavities, 0 to 1. It is 0.5 by default. |
| `readonly rust?: number` | The share of rust streaks down porous vertical faces, 0 to 1. It is 0.4 by default. |
| `readonly wear?: number` | The share of pale wear on convex edges, 0 to 1. It is 0.7 by default. |

## `SurfaceMaskOptions`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `SurfaceMaskOptions`, which extends `SurfaceMaskAmounts`.

The mask texture and rule amounts that `materials.standard` takes, which `setSurfaceMasks` changes at run time. The texture fills the occlusion map slot.

| Member | Description |
| --- | --- |
| `readonly texture: Texture` | The RGBA8 linear mask texture that the asset tool bakes, sampled at the coordinates its uvSet names, as the occlusion map is. |

## `TextureChanges`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

```ts
type TextureChanges<Wgsl> = string extends WgslTextures<Wgsl> ? { readonly [name: string]: Texture | null | undefined; } : { readonly [Name in WgslTextures<Wgsl>]?: Texture | null; } & { readonly [Slot in Exclude<keyof MapChanges, WgslTextures<Wgsl>>]?: never; };
```

The textures that `setMaps` of a custom material changes, by the names that the WGSL declares. A texture replaces the slot's texture, `null` takes it away, so the slot samples as white, and a texture left out stays as it is. A name that the WGSL does not declare fails the type check. WGSL whose textures TypeScript cannot see takes any name, and the engine checks the names when it runs.

## `TextureValues`

Source: [packages/engine/src/scene/wgsl-uniforms.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/wgsl-uniforms.ts).

```ts
type TextureValues<Wgsl> = string extends WgslTextures<Wgsl> ? { readonly [name: string]: Texture | undefined; } : [WgslTextures<Wgsl>] extends [never] ? { readonly [name: string]: never; } : { readonly [Name in WgslTextures<Wgsl>]?: Texture; };
```

The textures of a custom material by name, each optional, which the `textures` option takes. A name that the WGSL does not declare fails the type check. WGSL whose textures TypeScript cannot see takes any name, and the engine checks the names when it runs.

## `UniformType`

Source: [packages/engine/src/scene/wgsl-uniforms.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/wgsl-uniforms.ts).

```ts
type UniformType = 'f32' | 'i32' | 'u32' | 'vec2f' | 'vec3f' | 'vec4f';
```

A type that a uniform of custom WGSL can have, as a field of its `struct Uniforms`.

## `UniformValue`

Source: [packages/engine/src/scene/wgsl-uniforms.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/wgsl-uniforms.ts).

```ts
type UniformValue = number | string | readonly number[];
```

The value of a uniform whose type TypeScript cannot see. An `f32`, `i32` or `u32` uniform takes a number, and a `vec2f`, `vec3f` or `vec4f` uniform takes an array of 2, 3 or 4 numbers. A `vec3f` uniform also takes an sRGB color as `color` takes it, which the engine converts to linear.

## `UniformValueByType`

Source: [packages/engine/src/scene/wgsl-uniforms.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/wgsl-uniforms.ts).

Interface `UniformValueByType`.

The value that a uniform of each type takes. An `f32`, `i32` or `u32` uniform takes a number, and `i32` and `u32` take whole numbers. A `vec2f` or `vec4f` uniform takes 2 or 4 numbers. A `vec3f` uniform takes 3 numbers, or an sRGB color as `color` takes it, which the engine converts to linear.

| Member | Description |
| --- | --- |
| `f32: number` | A number. |
| `i32: number` | A whole number. |
| `u32: number` | A whole number, 0 or more. |
| `vec2f: readonly [number, number]` | Two numbers. |
| `vec3f: ColorInput` | Three numbers, or a color. |
| `vec4f: readonly [number, number, number, number]` | Four numbers. |

## `UniformValues`

Source: [packages/engine/src/scene/wgsl-uniforms.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/wgsl-uniforms.ts).

```ts
type UniformValues<Wgsl> = WgslUniforms<Wgsl> extends infer Uniforms extends { readonly [name: string]: UniformType; } ? string extends keyof Uniforms ? { readonly [name: string]: UniformValue | undefined; } : { readonly [Name in keyof Uniforms]?: UniformValueByType[Uniforms[Name]]; } : never;
```

The values of WGSL's uniforms by name, each optional and of the kind that its type takes. The `uniforms` option and `set` of a custom material take them. A name that the WGSL does not declare fails the type check. WGSL whose uniforms TypeScript cannot see takes any name, and the engine checks the names when it runs.

## `UnlitOptions`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `UnlitOptions`, which extends `UnlitValues`, `MaterialFeatures`, `MaterialName`.

Options of `materials.unlit`.

| Member | Description |
| --- | --- |
| `map?: Texture` | A color map, in sRGB, whose color multiplies `color`. It is fixed when the material is created, and meshes need texture coordinates to show it. |

## `UnlitValues`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `UnlitValues`, which extends `MaterialOptions`.

The values of an unlit material, which `set` changes at any time.

| Member | Description |
| --- | --- |
| `color?: ColorInput` | The color that the surface shows whatever the lights: a hex string or a number in sRGB, or three linear components from 0 to 65504. Above 1, the surface is brighter than white. |
| `uvTransform?: UvTransform` | Where the map sits on the texture coordinates. The default leaves it as it is. |
| `mapUvTransforms?: MapUvTransforms` | The map's own transform, where a file gives it one, as it does each of its textures. |

## `UvTransform`

Source: [packages/engine/src/scene/resources.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/resources.ts).

Interface `UvTransform`.

Where a material's maps sit on the texture coordinates. The engine turns the coordinates by `rotation` about their origin, scales them by `repeat`, and then adds `offset`: u' = repeat.u × (u cos r + v sin r) + offset.u, and v' = repeat.v × (v cos r − u sin r) + offset.v. A transform that leaves a value out takes its default.

| Member | Description |
| --- | --- |
| `offset?: readonly [number, number]` | The shift along u and v. The default is `[0, 0]`. |
| `repeat?: readonly [number, number]` | How many times the maps repeat along u and v. The default is `[1, 1]`. |
| `rotation?: number` | The turn in radians, about the coordinates' origin. The default is 0. |

## `WgslTextures`

Source: [packages/engine/src/scene/wgsl-uniforms.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/wgsl-uniforms.ts).

```ts
type WgslTextures<Wgsl> = [Wgsl] extends [string] ? TextTextures<Wgsl, never> : CompiledTextures<Wgsl>;
```

The names of the textures that WGSL declares as `var name: texture_2d<f32>;`, as one union, such as `'detail' | 'noise'`. TypeScript sees them in a template literal that a `wgsl` block comment tags. It sees them in a `.wgsl` file once the null3D Vite plugin has written the file's declaration. WGSL whose textures TypeScript cannot see gives `string`, which takes any name.

## `WgslUniforms`

Source: [packages/engine/src/scene/wgsl-uniforms.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/wgsl-uniforms.ts).

```ts
type WgslUniforms<Wgsl> = [Wgsl] extends [string] ? TextUniforms<Wgsl> : CompiledUniforms<Wgsl>;
```

The uniforms that WGSL declares as the fields of its `struct Uniforms`, each name with its type, such as `{ tint: 'vec3f'; width: 'f32' }`. TypeScript sees them in a template literal that a `wgsl` block comment tags. It sees them in a `.wgsl` file once the null3D Vite plugin has written the file's declaration. WGSL whose uniforms TypeScript cannot see, such as text in a `string` variable, gives a record that takes any name.
