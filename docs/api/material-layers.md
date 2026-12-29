---
id: api/material-layers
title: Material layers
summary: "Specular reflection, transmission, diffuse transmission, subsurface, clear coat, sheen, iridescence and anisotropy."
---

# Material layers

The standard material can take extra layers over its base surface. Each layer is an option of the standard material's options type, which [the Materials API reference](reference/materials.md) lists with the base options. [Materials](materials.md) explains the base values, the maps and the alpha modes that the layers use.

Give a layer's option when you create the material, even as 0, so that `set` can change its value later. A material without a layer draws without it and pays nothing for it. The shaders of a layer load the first time that a material uses it.

## Specular reflection and index of refraction

A surface reflects some light like a mirror, blurred by its roughness. This is its specular reflection. A metal's reflection takes its base color. A non-metal's reflection is white, and weak when you look at the surface head on: 4% of the light with the defaults.

It grows to all the light at grazing angles.

Three values change the non-metallic part, as glTF's `KHR_materials_ior` and `KHR_materials_specular` extensions do. The standard material's own lighting and shaders draw them, with the formulas in this table.

| Value | Head on | At grazing angles |
| --- | --- | --- |
| `ior` | Reflects `((ior - 1) / (ior + 1))^2` of the light: 4% at 1.5, as for glass and plastic, 11% at 2, and none at 1 | No change |
| `specularColor` | Multiplies the reflection, up to all the light. Components above 1 raise it past what `ior` gives | No change: the reflection stays white |
| `specularIntensity` | Multiplies the reflection | Multiplies it too, so 0 leaves only diffuse light |

Light that the surface reflects does not reach its diffuse color, so a stronger reflection darkens the diffuse part. Metals ignore the three values, and a material with a `metalness` between 0 and 1 blends both parts. The defaults draw exactly as a material without them.

```ts
// sketch.ts
// Paint that reflects more than plastic does, and cloth that reflects little.
const paint = materials.standard({ color: '#8a1020', roughness: 0.25, ior: 1.8 });
const cloth = materials.standard({ color: '#4a5a70', roughness: 0.8, specularIntensity: 0.3 });
```

## Transmission

A surface with `transmission` lets the light behind it through. Use it for glass, ice, gems and clear water. [transmission.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/transmission.rs) copies the scene and blurs it, and [refraction.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/refraction.wgsl) bends the light. The `blend` alpha mode only mixes the surface's color over what lies behind it. Light that passes through a surface bends, blurs and takes the color of the volume under it:

| Value | What it does |
| --- | --- |
| `transmission` | How much light passes through. That share of the surface's diffuse light becomes the light from behind it, times the base color. A custom material can give that light [a color of its own](../shaders/surface-functions.md#a-color-for-the-light-that-passes). The surface's reflections stay, so glass still shows its highlights and the environment |
| `transmissionMap` | The same share, per texel, in red. Its red multiplies `transmission`. It samples the specular intensity slot's texture array at a layer of its own, so a specular intensity map may draw beside it |
| `ior` | How far the light bends where it enters the volume. Glass is 1.5, water 1.33 |
| `dispersion` | How strongly the light that passes through separates into colors, 0 or more: 20 divided by the Abbe number, as glTF's `KHR_materials_dispersion` gives it. A diamond's 0.36 is weak and rutile's 2.04 is strong. Each color bends by its own index of refraction, so the edges of a prism or a gem show a rainbow. 0 bends every color alike |
| `thickness` | How deep the volume is. The light leaves it this far along the bent direction, so a thicker volume shows what lies behind it farther away. 0 is a thin wall, such as a window pane, which bends nothing |
| `thicknessMap` | The thickness, per texel, in green. Its green multiplies `thickness`. It samples the specular color slot's texture array at a layer of its own, so a material with a thickness map takes no specular color map |
| `roughness` | How much the light from behind blurs: none at 0, and very blurred at 1. An `ior` of 1 blurs nothing |
| `attenuationColor`, `attenuationDistance` | The color of the volume. White light takes `attenuationColor` after `attenuationDistance` inside it, and a deeper color farther in. The default absorbs nothing |

```ts
// sketch.ts: a smooth glass ball, a frosted one, and a ball of blue tinted glass.
const glass = materials.standard({ transmission: 1, roughness: 0, thickness: 1.4 });
const frosted = materials.standard({ transmission: 1, roughness: 0.4, thickness: 1.4 });
const tinted = materials.standard({
  transmission: 1, roughness: 0.05, thickness: 1.4,
  attenuationColor: '#3d9be0', attenuationDistance: 0.8,
});
```

Give `transmission` when you create the material, even as 0, to change it later with `set`. The option picks the shader that samples what lies behind the surface. A material created without it lets no light through. `dispersion` needs no such choice: `set` changes it at any time, and it shows on a material that `transmission` lets light through. In development builds, a `dispersion` below 0 throws [E1108](../errors/E1108.md).

### How it draws

After the camera's view draws its opaque objects, the engine copies their colors into a texture with a chain of smaller, blurred copies. Surfaces that let light through then draw with the blended objects, farthest first. Each one samples the copy where its bent light ray leaves the volume, at a blur that its roughness picks.

- Only opaque objects show through. Another surface that lets light through, or a blended one, does not show through glass in front of it.
- The copy keeps the opaque objects' depth too. A bent ray can land on an opaque object in front of the surface, such as a flower on the bank of a stream. The surface then shows what lies straight behind it instead.
- The volume is a model, not a ray through the real shape. A ball with `thickness` set to its diameter looks right through its middle.
- With `dispersion`, light follows three rays, one per color, each bent by a slightly different index of refraction. Red takes the lowest index. Each color keeps the light that its own ray reaches, so a gem's edges separate white light into colors.
- `thickness` is in the mesh's own units, and the object's scale multiplies it.
- Such a surface takes the `opaque`, `mask` or `blend` alpha mode. A mask decides which pixels draw, and the light from behind fills the pixels that remain. `hash` throws [E1217](../errors/E1217.md).
- Views other than the camera's, such as [scene passes](render.md#scene-passes) and [reflection passes](render.md#reflection-passes), have no copy. There the surface shows the environment's light along the bent ray.
- A material with `transmissionMap` or `thicknessMap` may also give the specular maps, except for the pairs in [Texture maps](materials.md#texture-maps).
- A layered material keeps the two maps beside a clear coat, a sheen, iridescence or anisotropy, except for the pairs in [Texture maps](materials.md#texture-maps).

Nothing runs until the first surface that lets light through draws. To load its shaders before the first frame, list `'transmission'` in `createEngine`'s `preload` option.

<details>
<summary>Technical details: what transmission costs</summary>

Then each frame copies the camera's opaque colors once and makes the blurred copies. The copy's target has the render size and a full chain of smaller levels, which adds about a third to its first level. It takes 8 bytes per pixel on the HDR path and 4 on the 8-bit path. The camera's opaque and see-through objects then draw in two render passes instead of one. A material with `dispersion` samples the copy three times, once for each color; a material without it samples the copy once.

</details>

## Light through thin surfaces

A surface with `diffuseTransmission` lets the light that reaches its back through to its front, as glTF's `KHR_materials_diffuse_transmission` describes. [translucency.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/translucency.wgsl) lights the back. A leaf, a petal, a lampshade or an ear then glows where the sun or a lamp shines behind it. The light from behind spreads out evenly, as the diffuse light does, so the surface does not show what lies behind it. It takes the shade of its place, as the light on the front does: the sun's and the lamps' shadows, the [light probe grid](environment.md#the-light-probe-grid) and the [reflection probes](environment.md#reflection-probes). So a leaf in a dark room stays dark, and a curtain between a dark room and the day glows.

For glass and water, which do, use `transmission`.

![Backlit leaves and petals under a low sun, with a paper lantern.](../images/api/materials/translucency.webp)

Diffuse transmission.

| Value | What it does |
| --- | --- |
| `diffuseTransmission` | The share of the surface's diffuse light that passes through to the other side. The front keeps the rest, and the specular reflection stays. 0 lets nothing through, and 1 lets all the diffuse light through, as a sheet of paper does |
| `diffuseTransmissionColor` | Tints the light that passes through. The base color does not tint it, so give a leaf its green here. In an instance batch, each [row's color](../concepts/instances.md#per-row-colors) tints it too |
| `thickness`, `attenuationColor`, `attenuationDistance` | A volume under the surface, which takes the volume's color over its thickness, as for transmission |

```ts
// sketch.ts: leaves that glow yellow green against a low sun, and a red lampshade.
const leaves = materials.standard({
  color: '#3f7a2a', roughness: 0.6, doubleSided: true, alphaMode: 'mask', map: leafTexture,
  diffuseTransmission: 0.35, diffuseTransmissionColor: '#c8e070',
});
const shade = materials.standard({
  color: '#f4e6d0', doubleSided: true,
  diffuseTransmission: 0.5, diffuseTransmissionColor: '#ff9a5c',
});
```

Give a leaf material values from these ranges. Petals and paper are thinner than leaves and let more through, so the [translucency demo](https://github.com/null3d-engine/null3d/tree/main/examples/translucency) keeps its petals at 0.7 and its paper lantern at 0.85; the measured range is for leaves.

<details>
<summary>Technical details: the measured values of a leaf</summary>

A measured leaf reflects about 7 to 11 percent of visible light and transmits about 4 to 6 percent of it, and almost all of that comes out diffuse. The share of its diffuse light that passes through therefore sits near a third: 0.25 to 0.45. Its gloss is a dielectric's, with a reflectance at normal incidence of about 0.03 to 0.04 and a perceptual roughness of 0.35 to 0.6.

</details>

Give `diffuseTransmission` when you create the material, even as 0, to change it later with `set`. The option picks the shaders that light the back. A material created without it lets no light through to its other side.

- Shadows fall on the light from behind. A leaf in the shade of another leaf shows no sun through it.
- The surface's own shadow lets no light through. A shadowed lamp inside a closed mesh of such a material makes the mesh glow, but lights nothing outside it. Give the shell or the lamp no `castShadows` ([Shadows](../concepts/shadows.md#which-objects-cast-and-receive)).
- The sun, the lamps, the ambient and hemisphere lights and the scene's environment all shine through from the surface's far side.
- Thin surfaces such as leaves and paper usually draw both faces, so give them `doubleSided`. A closed mesh, such as an ear or a candle, lets the light through the face that the light reaches. Give it a `thickness` with `attenuationColor` and `attenuationDistance` to tint the light by how deep it goes.
- In a light probe grid, the light from behind comes from the probes half a spacing behind the surface. Where a curtain, a blind or a cloth roof divides a dark room from the day, let the grid's box reach at least one spacing past it. A grid that ends at the curtain has no probes in the day, so the curtain stays dark.
- The probes on both sides of a sheet or a wall mix over one spacing. So a curtain just past a row of probes can glow at about half its strength. Move the grid until the curtain stands about midway between two rows. A leaf close to a thin wall can show some of the day outside. Place the probes closer together there.
- A surface with both `transmission` and `diffuseTransmission` lets light through by transmission alone.
- `diffuseTransmissionMap` and `diffuseTransmissionColorMap` vary the two values across the surface. They take the places of the specular maps, which such a material does not take. See [Texture maps](materials.md#texture-maps).
- A material with a clear coat, a sheen, iridescence or anisotropy, or with the `weighted` blending, takes no `diffuseTransmission`. Development builds throw [E1217](../errors/E1217.md) for it. A glTF file's layers win over its diffuse transmission.

Nothing runs while no material has `diffuseTransmission`. To load its shaders before the first frame, list `'translucency'` in `createEngine`'s `preload` option.

For the shadow that a thin or colored panel casts on what lies behind it, give its material a `shadowTransmission` color (see [Tinted shadows](../concepts/shadows.md#tinted-shadows)). The shadow takes that color, and the volume's `attenuationColor`, `attenuationDistance` and `thickness` absorb part of the light by Beer's law. `diffuseTransmission` lights the panel itself; `shadowTransmission` tints the shadow it casts.

<details>
<summary>Technical details: what light through thin surfaces costs</summary>

Each pixel of such a surface adds one product per light, and one more reading of the ambient light and the environment, from behind. A light probe grid adds four texture reads there, and each of the at most two reflection probes at a pixel adds one. The sun's shadow lookup runs on both faces of such a surface, where other surfaces skip it on the side away from the sun.

</details>

## Light under the surface

Light that enters skin, wax or marble leaves it a little way from where it entered, redder the further it went. A material with `subsurfaceRadius` draws that look in one of two forms, driven by the same values.

On High and Ultra, [subsurface.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/subsurface.rs) blurs the light, with [subsurface.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/subsurface.wgsl) as its blur shader. A skin pass draws the scattering objects again, and two separable steps spread their diffuse light over the radius with Burley's profile. The edges of their shadows, the light at the side of a nose and the detail of their maps then go soft. Its highlights stay sharp, since only the diffuse light spreads.

![Wax candles, a jade knot and a soap egg that glow softly by candlelight.](../images/api/materials/subsurface.webp)

Light under the surface.

Where that blur is off, on Low and Medium and on phones and tablets at those presets, the standard material's lookup shader draws a pre-integrated response instead. It convolves each channel's light with a diffusion kernel over the surface's curvature, so the terminator softens and light wraps past it around curved forms, redder where `subsurfaceColor` gives that channel a longer distance. It runs in the main pass on WebGPU and WebGL2, on both the 8-bit and the HDR paths, with no pass and no target of its own. It softens the terminator and light near it; cast shadows, texture detail and the indirect light stay as they are. With `diffuseTransmission`, light from behind still glows through thin parts on both forms, and the blur spreads that light too.

| Value | Meaning |
| --- | --- |
| `subsurfaceRadius` | How far light spreads under the surface, in world units taken as meters. Skin takes about 0.01, wax about 0.02, and marble a few millimeters |
| `subsurfaceColor` | How far each channel spreads, as a share of the radius: its linear red, green and blue. Skin's red spreads furthest, about `[1, 0.4, 0.25]`. White spreads every channel as far |

```ts
const skin = materials.standard({
  color: '#e0b49c', roughness: 0.45,
  subsurfaceRadius: 0.012, subsurfaceColor: [1, 0.4, 0.25],
});
const wax = materials.standard({
  color: '#f3e3c8', roughness: 0.4,
  subsurfaceRadius: 0.025, subsurfaceColor: [1, 0.55, 0.32],
  diffuseTransmission: 0.35, diffuseTransmissionColor: '#ffb070',
});
```

Give `subsurfaceRadius` when you create the material, even as 0, to change it later with `set`. A material created without it draws neither form. With `diffuseTransmission` too, light from behind glows through the surface's thin parts, as through an ear or a candle's rim; `thickness` sets the distance that light crosses, as for [light through thin surfaces](#light-through-thin-surfaces).

- The blur draws on the High and Ultra quality presets, where the quality setting `subsurfaceSamples` gives it 17 or 25 taps. Low and Medium give it 0, so the lookup draws there, as it does in WebGPU's compatibility mode and on phones and tablets at those presets. `quality.set({ subsurfaceSamples: 11 })` turns the blur on at any preset.
- The blur draws on the HDR path only. Compatibility mode with MSAA starts on the 8-bit path. A `subsurfaceSamples` setting above 0 that the page or the sketch gives moves it to HDR color with FXAA, as bloom does. A preset's taps alone do not move it. `engine.capabilities.hdr` says which path the engine started on. The lookup draws on either path.
- Materials that blend or let light through by `transmission`, custom materials and instance batches take neither form. Development builds throw [E1217](../errors/E1217.md) for `subsurfaceRadius` on `materials.shader`.
- The lookup smooths curved surfaces and wraps light around them. A flat surface has no curvature to spread it over, so the lookup draws there as without a radius. The sun and the other directional lights, and the point and spot lights of a cluster, take the lookup; rectangle and tube lights keep their own diffuse light.
- A blur narrower than a pixel draws nothing, so distant objects cost nothing more.
- The glTF loader reads the draft `KHR_materials_volume_scatter`: each channel spreads `attenuationDistance` times its `multiscatterColor`. See [Assets](assets.md).

The lookup's shader builds load on first use, the first time a scattering material draws where the blur is off. A page that draws no scattering material there loads none of them, and its standard material's shaders carry no lookup code. The blur's skin pass and its steps load on first use too. To load either before the first frame, list `'subsurface_lookup'` or `'subsurface'` in `createEngine`'s `preload` option.

<details>
<summary>Technical details: what light under the surface costs</summary>

While the blur draws, the objects with a radius draw a second time, in a skin pass that shades their diffuse light into a target of their own. Two full-screen steps then blur it across and down. Each reads its taps only at skin pixels whose blur covers a pixel or more, and every other pixel reads one texel. The targets take 36 bytes per pixel of the render size.

The lookup adds no pass, target, texture or permutation bit. Its builds are separate shader files that load on first use for a page that draws a scattering material where the blur is off; a page without one downloads none, and its standard material's shader carries no lookup code. At a pixel of a scattering material whose surface curves, the lookup replaces each direct light's diffuse cosine by the pre-integrated response of each channel, and reads no texture. A flat pixel skips it. The blur applies no screen-space step at 0 taps, so no other cost of its own remains.

</details>

## Clear coat and sheen

Two layers can lie over the standard material's surface, as glTF's `KHR_materials_clearcoat` and `KHR_materials_sheen` extensions describe them, with [coat_sheen.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/coat_sheen.wgsl) as their lobes:

![A red car on a plinth in the rain, over wet cobbles whose puddles shine with a clear coat, beside a velvet cushion with a sheen.](../images/api/materials/coat-and-sheen.webp)

Clear coat and sheen.

The [car paint add-on](../guides/car-paint.md) builds a paint material with a clear coat over its paint.

- A **clear coat** is a thin, clear, shiny film, such as the lacquer of car paint, varnish on wood, or water on a stone. It has highlights and a reflection of its own, at its own roughness. Where it reflects light, it dims what lies under it. So a rough red paint under a smooth coat shows a sharp reflection over a soft color.
- A **sheen** is the soft glow that cloth, velvet and fuzz take at grazing angles, where the light catches the tips of their fibers. Its color tints the glow. Light that the sheen reflects does not reach the surface under it.

| Value | What it does |
| --- | --- |
| `clearcoat` | How much of the coat covers the surface, from none at 0 to all at 1 |
| `clearcoatRoughness` | How rough the coat is. 0 is a mirror finish |
| `clearcoatNormalScale` | How strongly `clearcoatNormalMap` bends the coat's normals. Without a coat normal map, the coat lies smooth over the mesh, whatever the `normalMap` does to the surface under it |
| `sheenColor` | The color of the sheen. Black, the default, gives no sheen |
| `sheenRoughness` | How wide the sheen spreads, from a narrow rim at 0 to a soft glow across the surface at 1 |

```ts
// sketch.ts: car paint, a wet stone and red velvet, in an environment's light.
scene.setEnvironment(await assets.builtinEnvironment('room'));
const paint = materials.standard({
  color: '#a3131b', metalness: 0.5, roughness: 0.5,
  clearcoat: 1, clearcoatRoughness: 0.03,
});
const wetStone = materials.standard({
  color: '#4a4844', roughness: 0.9, clearcoat: 0.8, clearcoatRoughness: 0.05,
});
const velvet = materials.standard({
  color: '#4a0613', roughness: 0.9, sheenColor: '#ff7a8f', sheenRoughness: 0.4,
});
```

Give any of these values, or a layer map, when you create the material, to change the layers later with `set`. The option picks the shader that lights the layers. A material created without them has no layers, and pays nothing for them. A coat of 0 and a black sheen draw exactly as no layers.

### Maps of the layers

| Option | Channels | What it does |
| --- | --- | --- |
| `clearcoatMap` | R, linear | Multiplies `clearcoat` |
| `clearcoatRoughnessMap` | G, linear | Multiplies `clearcoatRoughness` |
| `clearcoatNormalMap` | RGB, linear | Bends the coat's normals in tangent space, scaled by `clearcoatNormalScale` |
| `sheenColorMap` | RGB, sRGB | Multiplies `sheenColor` |
| `sheenRoughnessMap` | A | Multiplies `sheenRoughness` |

The layers' maps take the places of the light map and the specular maps. So a material with a clear coat, a sheen, iridescence or anisotropy takes no `lightMap`, `specularIntensityMap` or `specularColorMap`, and no `diffuseTransmission`. Development builds throw [E1217](../errors/E1217.md) for them, and production builds draw the material without them. Its `specularIntensity` and `specularColor` values still apply.

Give `clearcoatMap` and `clearcoatRoughnessMap` as one texture, with the coat in red and its roughness in green, and `sheenColorMap` and `sheenRoughnessMap` as one texture, with the roughness in alpha. glTF packs them this way, and two textures for a pair throw E1217. An sRGB texture keeps its alpha linear, so one sRGB texture holds the sheen's color and roughness.

A material with `transmission` keeps its `transmissionMap` and `thicknessMap` beside the layers, except for the pairs in [Texture maps](materials.md#texture-maps).

### How the layers draw

- The coat reflects 4% of the light head on and all of it at grazing angles. It reflects the scene's environment at its own roughness, and the occlusion map and ambient occlusion darken that reflection.
- The sheen is lit by each light, and by the ambient light and the environment. The surface under a strong sheen shows slightly brighter at grazing angles than the glTF extension's reference.
- Emitted light lies under the coat too, so a coat dims a glowing surface where it reflects.

<details>
<summary>Technical details: the layers' models</summary>

The coat is a second GGX highlight. The sheen is the Charlie highlight of cloth (Estevez and Kulla). A curve fit of the sheen's reflectance, which needs no lookup table, gives how much light the sheen keeps from the surface under it; at grazing angles the fit gives a little less than the exact value.

</details>

The layers' shaders load the first time you create a material with layers. To load them before the first frame, list `'coat_sheen'` in `createEngine`'s `preload` option.

<details>
<summary>Technical details: what the layers cost</summary>

A layered material costs each of its pixels, per light, one more highlight for the coat and one for the sheen, and one more environment read for the coat. A layer that a material does not use costs almost nothing. Materials without layers draw with no extra texture and their shaders do not change.

</details>

## Iridescence and anisotropy

Two more effects sit in the same shaders as the clear coat and the sheen, and a material takes them with the same options. [iridescence.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/iridescence.wgsl) holds the thin film.

![A beetle with a shifting film on a brushed metal plinth, among soap bubbles.](../images/api/materials/iridescence-and-anisotropy.webp)

Iridescence and anisotropy.

- **Iridescence** is the color that a thin film adds to a reflection, as on a soap bubble, an oil slick, a beetle's shell or a pearl. The film reflects each wavelength by its own phase, so the color depends on the film's thickness and on the angle you see it from. The engine uses Belcour and Barla's thin-film formulas.
- **Anisotropy** stretches the surface's highlight along one direction, as the grain of brushed metal spreads it across the grooves instead of around them. The engine uses an anisotropic GGX lobe, after Filament.

| Value | What it does |
| --- | --- |
| `iridescence` | How much of the film's color shows, from none at 0 to all at 1 |
| `iridescenceIor` | The film's index of refraction. A value near 2 shows the colors most strongly, and 1 leaves the reflection as it was |
| `iridescenceThicknessRange` | The film's least and greatest thickness, in nanometers. Thinner films show blue and violet, and thicker ones show red and green |
| `anisotropy` | How far the highlight stretches, from a round lobe at 0 to a line at 1 |
| `anisotropyRotation` | The direction along which it stretches, in radians from the surface's tangent |

```ts
// sketch.ts: a beetle's shell and a brushed disc, in an environment's light.
scene.setEnvironment(await assets.builtinEnvironment('room'));
const shell = materials.standard({
  color: '#0d3a24', metalness: 1, roughness: 0.22,
  iridescence: 1, iridescenceIor: 1.9, iridescenceThicknessRange: [180, 620],
});
const brushed = materials.standard({
  color: '#c9ced8', metalness: 1, roughness: 0.28,
  anisotropy: 0.85, anisotropyMap: grainMap,
});
```

Give any of these values, or a map, when you create the material, to change the values later with `set`. The option picks the shaders that light the layers above the surface, which load on first use.

### Maps of iridescence and anisotropy

| Option | Channels | What it does |
| --- | --- | --- |
| `iridescenceMap` | R, linear | Multiplies `iridescence` |
| `iridescenceThicknessMap` | G, linear | Mixes `iridescenceThicknessRange` between its two values |
| `anisotropyMap` | RG direction, B strength, linear | Red and green give the direction in the tangent plane, and blue multiplies `anisotropy` |

A material with these maps takes no `lightMap` and no specular maps, since the maps take their places. A material takes the maps of a clear coat and a sheen, or the maps of iridescence and the anisotropy: the coat's and the sheen's maps fill every place. Development builds throw [E1217](../errors/E1217.md) for a material that asks for both families.

Production builds keep the coat's and the sheen's maps and draw the others' values alone. The glTF loader keeps the coat's and the sheen's maps and notes the others. A material with `transmission` keeps its `transmissionMap` and `thicknessMap` beside these maps, except for the pairs in [Texture maps](materials.md#texture-maps).

A material with `anisotropy` draws with or without a map. The direction that it stretches along comes from the surface's tangent frame. The frame is the mesh's tangents where it has them, else the texture coordinates, else the normal map's coordinates where the material also has a normal map. A material without a map and with no texture coordinates takes any frame square to the surface.

### How the film and the stretch draw

- The film's Fresnel term takes the place of the surface's own where `iridescence` applies. So the highlight and the reflection both take the film's colors, and a metal shows them over its base color.
- The film does not change the shape of the highlight, the diffuse light or the light that passes through the surface.
- The stretched lobe changes how each light's highlight spreads.
- The reflection of the environment bends away from the normal across the stretched direction. So brushed metal shows a long reflection rather than a dot.
- Rectangles and tubes of light shade the surface without the stretch.

These effects add nothing to a material without them. To load their shaders before the first frame, list `'coat_sheen'` in `createEngine`'s `preload` option.

<details>
<summary>Technical details: what iridescence and anisotropy cost</summary>

They run in the shaders of the layers above the surface, which load the first time you create a material with a clear coat, a sheen, iridescence or anisotropy. A film costs one short series of cosines per pixel, and a stretched lobe costs a few more terms per light.

</details>

## Related pages

- [Materials](materials.md): the base values under the layers, and the texture maps that the layers use.
- [Surface functions](../shaders/surface-functions.md): the WGSL that sets a layer in a custom material.
- [Clear coat and sheen](https://github.com/null3d-engine/null3d/tree/main/examples/coat-and-sheen): candy paint, carbon fiber and velvet in a rainy showroom.
- [Iridescence and anisotropy](https://github.com/null3d-engine/null3d/tree/main/examples/iridescence-and-anisotropy): a beetle's shell, soap bubbles and an oil slick.
- [Diffuse transmission](https://github.com/null3d-engine/null3d/tree/main/examples/translucency): broad leaves and coral petals let the low sun through.
- [Subsurface light](https://github.com/null3d-engine/null3d/tree/main/examples/subsurface): wax, jade and soap glow under the surface.
- [Dispersion in glass](https://github.com/null3d-engine/null3d/tree/main/examples/extra-shapes): a torus knot and polyhedra in glass that separates the light into colors.

## API reference

[The Materials API reference](reference/materials.md) lists every layer option with its type and description. The engine's doc comments make it.
