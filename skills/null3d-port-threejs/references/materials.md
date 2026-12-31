# Porting materials and textures

Engine docs: `porting/threejs-materials`, `api/materials`, `api/material-layers`, `api/textures`, `concepts/color-management`, `shaders/surface-functions`.

Every `materials.standard` option in section 1 is built, and the material shades as three.js's `MeshStandardMaterial` does. `materials.unlit` takes `color`, `opacity`, `map` and `uvTransform`. Both take `doubleSided`, `vertexColors`, `fog`, `alphaMode`, `alphaCutoff`, `blending`, `depthWrite`, `depthTest`, `colorWrite` and `depthBias`, and the standard material also takes `flatShading`. Both take `alphaToCoverage`, `forceSinglePass` and the `hash` alpha mode too. Custom materials (`materials.shader`) are built: surface functions, vertex offsets, uniforms and full shaders. They take every standard option but the texture maps. Textures in custom materials are built, so the alpha map recipe works. The matcap recipe uses `camera.view`, the camera's view matrix.

## Contents

1. MeshStandardMaterial
2. MeshPhysicalMaterial
3. MeshBasicMaterial
4. MeshLambertMaterial and MeshPhongMaterial
5. MeshToonMaterial and MeshMatcapMaterial
6. Other three.js materials
7. Texture settings
8. Recipes: toon, clipping plane, matcap and alpha map
9. Checking material parity

## 1. MeshStandardMaterial

`MeshStandardMaterial` maps to `materials.standard`. Both follow the glTF metallic-roughness model, so values carry over. Rough surfaces in direct light look a little flatter: brighter at the edge with the light behind the camera, and darker against the light, because null3D's diffuse light follows the roughness too. Accept that difference when you compare the two.

| three.js | null3D | Notes |
| --- | --- | --- |
| `color` | `color` | Hex values are sRGB in both |
| `name` | `name` | Fixed when the material is created, and `material.name` reads it. A glTF file's material keeps the file's name. The scene's lighting report and its warnings show it, and a material without one shows as `material <n>` |
| `map` | `map` | Must be sRGB (`colorSpace: 'srgb'`). Its alpha multiplies `opacity` |
| `roughness`, `metalness` | `roughness`, `metalness` | Same meaning (perceptual roughness) and the same defaults |
| `roughnessMap`, `metalnessMap` | `metalnessRoughnessMap` | One texture: roughness in G, metalness in B, as glTF packs them. If the original uses two textures, pack them offline with `bunx @null3d/cli assets pack-orm orm.ktx2 --roughness r.png --metalness m.png` (`--occlusion ao.png` puts AO in R, for `aoMap` too) |
| `normalMap`, `normalScale` | `normalMap`, `normalScale: [x, y]` | Tangent space only. The frame comes from the mesh's tangents where it has them, else from the pixels around it, as in three.js. A mesh with tangents and a negative scale keeps its relief, where three.js turns the slopes along v over |
| `normalMapType: ObjectSpaceNormalMap` | Not supported | Convert to tangent space offline |
| `aoMap`, `aoMapIntensity` | `aoMap`, `aoMapIntensity` | three.js reads AO from the R channel; so does null3D. `aoMapDirectIntensity` has no three.js counterpart: it shades direct light in cracks too, and its default 0 leaves direct light whole, as in three.js. The shade in the corners of pale surfaces is lighter and warmer than in three.js |
| `lightMap`, `lightMapIntensity` | `lightMap`, `lightMapIntensity` | Usually on the second UV set: `assets.loadLightMap(url, { uvSet: 1 })`, or the texture option `uvSet: 1` for a map loaded another way. A texture's `offset` and `repeat` become `lightMapOffset` and `lightMapRepeat`. A directional light map's `directionTexture` becomes `lightMapDirection`: it is the light map's own texture, with the direction in its second mip level |
| `emissive`, `emissiveIntensity` | Same names | `emissive` is an sRGB color, as in three.js |
| `emissiveMap` | `emissiveMap` | Must be sRGB |
| `envMap`, `envMapIntensity` | `scene.setEnvironment(env)`, `envIntensity` | Per-material environment maps are not supported; one scene environment lights everything. An `envMap` from a `CubeCamera` becomes `scene.createReflectionProbe({ box, position })`, which lights every surface in its box. `envIntensity` multiplies the scene's `intensity`, where three.js uses `scene.environmentIntensity` in place of `envMapIntensity` under a scene environment |
| `envMapRotation` | `scene.setEnvironment(env, { rotation })` | The scene's rotation; materials share it |
| `scene.environment` from `PMREMGenerator` | `scene.setEnvironment(await assets.loadEnvironment(url))` | `loadEnvironment` takes the `.hdr` or `.exr` file that `HDRLoader` or `EXRLoader` loaded, and filters it on the GPU. Prefiltering it offline with `bunx @null3d/cli assets env` skips that work at load. `fromEquirectangular` of a `DataTexture` that code fills is `await assets.environmentFromData({ width, height, data })`, with linear light in a `Float32Array`. It takes the top row first: a `DataTexture` with `flipY` false, three.js's default, starts at the bottom row, so turn its rows over. `RoomEnvironment` is `await assets.builtinEnvironment('room')`, which the GPU makes with no file. `fromScene` of a scene that holds `Sky` is `await assets.skyEnvironment()`, called once: it follows `scene.setBackground({ sky })`. Reflections match three.js's PMREM, roughness by roughness |
| `bumpMap`, `bumpScale` | Same names | three.js's formula, so the look is the same. A `normalMap` wins over it, as in three.js. Load the map in the `linear` color space. A normal map made offline (`bunx @null3d/cli assets normal-from-bump bump.png normal.ktx2 --scale <bumpScale>`) costs less at run time |
| `displacementMap`, `displacementScale`, `displacementBias` | Same names | Vertices move as in three.js, and shadows, the depth prepass and culling bounds follow, so drop any `frustumCulled = false` added for it. Without a `normalMap` or `bumpMap`, null3D also bends the normals by the map's slope, where three.js shades the surface as if flat: tell the user the port looks less flat. Keep the mesh's segment counts, which the relief needs. `parallax: true` adds parallax occlusion mapping from the same map, which three.js does not have |
| `alphaMap` | Alpha packed into `map`'s alpha offline, or a surface function that samples the alpha map | three.js reads the alpha map's G channel (recipe in section 8) |
| `transparent: true`, `opacity` | `alphaMode: 'blend'`, `opacity` | Blended objects draw after the opaque ones, farthest first; an instance batch's rows sort one by one |
| `alphaTest` | `alphaMode: 'mask'`, `alphaCutoff` | Pass the `alphaTest` value as `alphaCutoff`, whose default is 0.5, as in glTF. The cut edges are smoothed by default, centered on the cutoff; add `alphaToCoverage: false` for three.js's hard edges, or `alphaToCoverage: 'three'` for its fade from the cutoff up |
| `alphaToCoverage` with `alphaTest` | `alphaMode: 'mask'`, `alphaCutoff` | On by default: the cut edges fade over one pixel, centered on the cutoff, and MSAA smooths them, so far foliage keeps its cover. `alphaToCoverage: 'three'` matches three.js's fade from the cutoff up. Without MSAA it is a plain mask. Without `alphaTest`, three.js turns raw alpha into coverage: use `alphaMode: 'hash'` |
| `alphaHash` | `alphaMode: 'hash'` | three.js's cells and threshold on the mesh's own positions, so the alpha sets the share of the surface that draws. The noise pattern differs: null3D's integer hash draws the same pattern on every GPU. `alphaCutoff` has no effect |
| `side: DoubleSide` | `doubleSided: true` | Fixed when the material is created. A back face lights as if it faced the camera, as in three.js. With `alphaMode: 'blend'` the back faces draw first, then the front faces, as in three.js |
| `forceSinglePass` | Same name | With `alphaMode: 'blend'` and `doubleSided`, one draw for both faces, in the mesh's triangle order |
| `side: BackSide` | Flip the geometry | Not a material option: in `geometry.fromArrays`, reverse each triangle's indices and negate the normals |
| `depthWrite`, `depthTest` | Same names | Fixed when the material is created. `depthTest: false` writes no depth either, as in three.js's WebGL renderer |
| `colorWrite: false` | Same name | Fixed when the material is created. Writes depth and no color, and its objects draw before the opaque objects that write color, so it hides the scene behind it. With `alphaTest`, the parts that the mask drops write no depth either. A plane with `blending: NoBlending` and `opacity: 0` that hides what lies behind a page becomes this |
| `polygonOffset`, `polygonOffsetFactor`, `polygonOffsetUnits` | `depthBias: { constant, slopeScale }` | Keep the three.js intent; the engine converts signs for reversed depth |
| `oitPass(scene, camera)` (`OITPassNode`) | `blending: 'weighted'` with `alphaMode: 'blend'` on each material that the pass blended, or the quality setting `momentTransparency: true` for the nearer layer | three.js's pass takes every transparent material of normal blending without transmission; in null3D each material asks for it. Same weight, the paper's equation 9. Custom materials do not take it. The moment layer draws the standard, basic and sprite materials whose blending is normal or weighted, twice, and is nearer three.js's exact result |
| `blending: NormalBlending / AdditiveBlending / MultiplyBlending` | `blending: 'normal' / 'additive' / 'multiply'` with `alphaMode: 'blend'` | Subtractive and custom blending are not supported. three.js blends an opaque material with additive or multiply blending too; null3D needs `alphaMode: 'blend'`. null3D blends in linear color, as `WebGPURenderer` does; `WebGLRenderer` blends after tone mapping and sRGB encoding, so see-through surfaces look a little lighter in null3D |
| `vertexColors`, `flatShading` | Same names | Fixed when the material is created: make one material for each combination. `vertexColors` needs a mesh with colors |
| `wireframe` | Same name, on standard, unlit and custom materials | Fixed when the material is created. Lines one pixel wide with the material's shading, as in three.js. `wireframeLinewidth` has no effect. For the outline edges of `EdgesGeometry`, use `scene.createLines({ positions, mode: 'segments' })` |
| `fog: false` | Same name | |
| `toneMapped: false` | `toneMapped: false` | Fixed when the material is created. The material keeps its color as the display shows it on both paths. On the HDR path a blended surface keeps the curve |
| `dithering` | Always on in the final pass | |
| `clippingPlanes`, `clipShadows` | A surface function with `alphaMode: 'mask'` (section 8) | The shadow is cut at the plane too, as with `clipShadows: true`: a masked material's shadow caster runs the alpha that its surface function sets. three.js's default is `clipShadows: false`. For it, also declare `fn coverage(input: SurfaceInput) -> f32` returning `1.0`: the caster then tests the coverage in place of the alpha, and the whole shadow stays |
| `shadowSide: DoubleSide` | `shadowSide: 'both'` | For ground that is an open sheet. The default matches three.js's |
| `precision`, `premultipliedAlpha` | Not needed | To store a texture's colors multiplied by alpha: `loadTexture(url, { premultipliedAlpha: true })` |

## 2. MeshPhysicalMaterial

`materials.standard` takes the index of refraction, specular, transmission, dispersion, clear coat, sheen, iridescence and anisotropy options of `MeshPhysicalMaterial` with the same names and formulas:

| three.js | null3D | Notes |
| --- | --- | --- |
| `ior` | `ior` | 1 or more; the default 1.5 reflects 4% head on, as `MeshStandardMaterial` does |
| `reflectivity` | `ior` | Convert: `ior = (1 + 0.4 * reflectivity) / (1 - 0.4 * reflectivity)`, as three.js does |
| `specularIntensity`, `specularIntensityMap` | Same names | The map's alpha multiplies the intensity; load it linear |
| `specularColor`, `specularColorMap` | Same names | The map is sRGB. Linear components above 1 carry over |
| `transmission`, `thickness`, `attenuationColor`, `attenuationDistance` | Same names | Give `transmission` at creation, even as 0, to change it later. A masked material keeps its transmission and its cut-out, as three.js does; `alphaMode: 'hash'` has no three.js counterpart and throws. Only opaque objects show through: three.js also shows the back faces of double-sided glass. Where the bent ray lands on an opaque object in front of the surface, null3D shows what lies straight behind the surface, and three.js shows that object's color. A bend that takes up more than a third of the way to the screen's edge is shorter in null3D, and three.js repeats the edge's pixels there |
| `dispersion` | Same name | 20 divided by the Abbe number, and 0 bends every color alike. It shows only with `transmission`, and `set` changes it at any time. Each color takes its own bent ray, with red at the lowest index, as three.js draws it. Load `KHR_materials_dispersion` files as three.js's `GLTFLoader` does |
| `transmissionMap`, `thicknessMap` | Same names | The transmission map's red multiplies the transmission and the thickness map's green multiplies the thickness, as three.js reads them. Each keeps a row slot of its own and samples a specular slot's texture array, so a material may give the specular maps beside it. The two maps of a slot draw together only when their images have one size and format, and a thickness map never shares a specular color map's array, because one is linear and the other sRGB. A layered material keeps them beside its layers unless a layer map fills the array that one of them samples: `clearcoatNormalMap` and `iridescenceThicknessMap` fill the transmission map's array, and the sheen's maps and `anisotropyMap` the thickness map's |
| `clearcoat`, `clearcoatRoughness`, `clearcoatNormalScale`, `clearcoatMap`, `clearcoatRoughnessMap`, `clearcoatNormalMap` | Same names | Give a clear coat option at creation, even as 0, to change it later. `clearcoatMap` and `clearcoatRoughnessMap` must be one texture (coat in red, roughness in green) |
| `sheen`, `sheenColor`, `sheenRoughness`, `sheenColorMap`, `sheenRoughnessMap` | `sheenColor` times `sheen`, and the same other names | No `sheen` option: multiply it into `sheenColor`. three.js's `sheen` defaults to 0, so a material without it has no sheen: leave the sheen options out. The two maps must be one texture (roughness in alpha) |
| `iridescence`, `iridescenceIOR`, `iridescenceThicknessRange`, `iridescenceMap`, `iridescenceThicknessMap` | `iridescence`, `iridescenceIor`, `iridescenceThicknessRange` and the same map names | Same thin-film formulas. Give an iridescence option at creation to change it later. Its maps and the anisotropy's take the coat's slots, so a material takes one family's maps |
| `anisotropy`, `anisotropyRotation`, `anisotropyMap` | Same names | Same lobe, with or without a map. Give no map and the direction comes from the mesh's tangents, else the coordinates, as three.js builds it; a surface with neither takes a steady direction. Rectangle and tube lights shade it without the stretch, as three.js's do |

A material with a clear coat or a sheen takes no `lightMap`, `specularIntensityMap`, `specularColorMap` or `diffuseTransmission`: the layers' maps take their places. Bake the light map into the base color, or split the object across two materials.

null3D also adds `hexTiling` to `materials.standard`, which three.js has no equivalent of: `hexTiling: true` reads each surface map through three rotated, shifted copies so a tiled map's repeat stops showing. Set it on tiled stone, plaster and ground; leave it off for directional maps, cloth, cutout cards, foam and decals. A material with a height map in the normal slot, a displacement map (with or without parallax, also beside a normal map) a light map, or an alpha mask or hash keeps the plain read. See `api/materials#hiding-a-repeating-map`.

glTF files with `KHR_materials_ior`, `KHR_materials_specular`, `KHR_materials_transmission`, `KHR_materials_volume`, `KHR_materials_dispersion`, `KHR_materials_clearcoat`, `KHR_materials_sheen`, `KHR_materials_iridescence` and `KHR_materials_anisotropy` load into these options. `KHR_materials_diffuse_transmission` loads into `diffuseTransmission` and `diffuseTransmissionColor`, which light leaves and petals from behind; three.js's `GLTFLoader` ignores that extension. The draft `KHR_materials_volume_scatter` loads into `subsurfaceRadius` and `subsurfaceColor`, which spread skin's light under its surface: a blur on the High and Ultra presets, and a pre-integrated lookup where that blur is off; three.js has no such form. The transmission and thickness textures load into `transmissionMap` and `thicknessMap`.

## 3. MeshBasicMaterial

`materials.unlit`: `color`, `opacity`, `map`, `uvTransform`, `vertexColors`, `doubleSided`, `fog`, `alphaMode`, `alphaCutoff`, `blending` and the depth options now. Its `envMap` and `reflectivity` (fake reflections) are not supported; use `materials.standard` with high metalness and low roughness for a reflective look.

## 4. MeshLambertMaterial and MeshPhongMaterial

Both become `materials.standard` with `metalness: 0`. The standard material adds a faint highlight, and keeps energy as `MeshStandardMaterial` does. So small differences are expected: accept them after a parity check, or tune.

- Lambert: `roughness: 1`. Emissive and maps carry over.
- Rough surfaces are lit more naturally than in three.js, so they look a little different. Accept that difference when you compare the two.
- Phong: start from `roughness = (2 / (shininess + 2)) ** 0.25`. That converts Blinn-Phong shininess to a GGX roughness through the common Beckmann approximation; treat it as a starting point and tune with parity images. Typical values: shininess 30 becomes 0.5, shininess 100 about 0.37.
- Phong `specular` color has no direct equivalent in a metalness workflow. Gray specular maps to roughness only; strongly colored specular needs a surface function.
- `specularMap` (Phong) can become a roughness map: bright specular means low roughness. Convert offline.

## 5. MeshToonMaterial and MeshMatcapMaterial

Both become custom-material recipes (section 8). Toon shading needs light-band steps. Surface functions do not read the scene's lights, so the recipe takes the light's direction as a uniform. For a toon look that follows every light and its shadows, step the light in `fn lobe(input: LobeInput) -> vec3f` instead. The engine calls it for the main directional light and each point and spot light, with `input.light` and the shadowed `input.irradiance`. Its color adds to that light's specular, beside the base lighting (engine docs `shaders/surface-functions`, a material's own lobe). So set `s.baseColor` to black and `s.roughness` to 1, as the toon recipe does. The engine calls no lobe for fill directional lights and area lights, so the bands do not follow them. Matcap looks up a texture by view-space normal in an `fn unlit` function, so it ignores scene lights, as three.js's matcap does. It uses a texture in a custom material and the camera's view matrix, `camera.view`.

## 6. Other three.js materials

| three.js | null3D |
| --- | --- |
| `MeshNormalMaterial` | `debug.view('normals')` for debugging (world-space normals; three.js shows view-space ones); a surface function that outputs the normal as color for a styled look |
| `MeshDepthMaterial`, `MeshDistanceMaterial` | `debug.view('depth')` for debugging; custom shadow materials are not needed |
| `ShadowMaterial` | `materials.shadowCatcher({ opacity })` |
| `PointsMaterial` | Options of `scene.createPoints`: `size` (with `sizeAttenuation`, world units: three.js's size times `tan(fov / 2)`; without it, CSS pixels), `sizeAttenuation`, `map`, `color`, `opacity`, `colors` for `vertexColors`, `alphaMode` (`'opaque'` by default; `'blend'` for `transparent`, `'mask'` with `alphaCutoff` for `alphaTest`), `blending`. Points do not vanish at the screen's edge as WebGL points do. Docs `api/points` |
| `LineBasicMaterial`, `LineDashedMaterial`, `LineMaterial` | Options of `scene.createLines`: `width` (1 for a one-pixel line), `worldUnits`, `dashed` with `dashSize`, `gapSize`, `dashScale` and `dashOffset`, `colors`. Docs `api/lines` |
| `SpriteMaterial` | Options of `scene.createSprites`: `map`, `atlas`, `color`, `opacity`, `sizeAttenuation` (sizes in CSS pixels when false), `alphaMode` (`'blend'` by default), `blending`; `rotation` is the batch's `rotations` array, one per sprite |
| `ShaderMaterial`, `RawShaderMaterial` | `materials.shader` in WGSL: a surface function, an unlit function (`fn unlit`), or a full shader (`references/shaders.md`) |
| `NodeMaterial` and TSL materials | `materials.shader` with a surface function (`references/shaders.md`) |
| `DecalGeometry` (add-on), with a material that has `polygonOffset` | A mesh of `geometry.box()` with `materials.decal({ map, normalMap, ... })`: `DecalGeometry`'s position, orientation and size become the box's `position`, `rotation` and `scale`. No geometry is cut, and no target mesh is named: the box marks every opaque surface inside it, lit by every light. Drop `polygonOffset`, `depthWrite: false` and `transparent: true`. `angleFade` and `edgeFade` hide the stretching that `DecalGeometry` shows at steep surfaces (`api/materials`) |
| `Reflector`, `Water`, `Water2` (add-ons) | A reflection pass, `render.addPass({ kind: 'reflection', writes, plane: { point, normal } })`, and a custom material whose surface function sets `s.reflection` from `reflection_uv` (`api/render`). `Reflector`'s `textureWidth` becomes the pass's `scale`, a share of the render size; its `color` becomes the material's `color` with `metalness: 1, roughness: 0`. `Water`'s `distortionScale` becomes about half as much `reach` in `rippled_reflection`, which takes `s.normal`, and `waterColor` and `sunColor` the material's color and the scene's sun. `Water`'s `waterNormals` texture becomes ripples from sine waves or `null3d::noise`, or a normal texture of the material. `Refractor` and `Water2`'s refraction become transmission: give the water's custom material `transmission`, `thickness` and `ior: 1.33`, and set `s.transmission` with the rippled normal (`api/material-layers`) |

To draw the whole main pass with one material, as three.js's `scene.overrideMaterial` does, set `scene.overrideMaterial = material`. Each mesh and instance batch keeps its mesh, its place and its rows. This also turns a scene of many materials into one look for a mask, a silhouette or a loading transition. Sprites, points, lines and particle systems keep their own materials. The shadow maps also keep each object's material, so a masked object still cuts its shadow. A sprite, point or line material throws E1224. Set the property to `null` to draw each object's own material again. Either change rebuilds the engine's draw tables in the next frame. For the built-in debug views, use `debug.view('normals')` and the other views instead.

## 7. Texture settings

| three.js | null3D `loadTexture` option |
| --- | --- |
| `colorSpace = SRGBColorSpace` (older: `encoding = sRGBEncoding`) | `colorSpace: 'srgb'` |
| No color space (data textures) | `colorSpace: 'linear'` |
| `flipY` (TextureLoader default true) | `flipY: true`; glTF textures always use `false` |
| `wrapS`, `wrapT` | `wrap: 'repeat' | 'clamp' | 'mirror'`, or `[u, v]` |
| `repeat`, `offset`, `rotation` | The material's `uvTransform: { repeat, offset, rotation }`, which places every map. `mapUvTransforms` gives one map its own, which is where three.js keeps each texture's |
| `center` | Bake into `offset`: rotating about center c equals rotating about the origin, then offsetting by c minus the rotated c |
| `anisotropy` | `anisotropy`, from 1 to 16 |
| `magFilter`, `minFilter` (`NearestFilter`) | `filter: 'nearest'` |
| `generateMipmaps` | `mipmaps` |
| `channel` | `uvSet` |
| `premultiplyAlpha` | `premultipliedAlpha` |
| `needsUpdate = true` after changing pixels | `texture.update(bitmap)`, or `texture.update(data)` for a texture from `textures.fromData` |

Texture formats: `loadTexture` decodes PNG, JPEG, WebP and AVIF files. It also loads KTX2 files of ETC1S or UASTC data, in the device's compressed format. KTX2 files of UASTC HDR data load too, as with three.js's `KTX2Loader`. They become `bc6h-rgb-ufloat` where the device has BC formats, and `rgb9e5ufloat` elsewhere. three.js uses ASTC HDR or half floats there. They stay linear, so keep tone mapping on. glTF textures in `EXT_texture_webp` and `EXT_texture_avif` load with no setup. Convert PNG and JPEG textures to KTX2 with `basisu -mipmap`, or with `bunx @null3d/cli assets optimize`. Use UASTC for normal maps and important color maps, and ETC1S where download size matters most. HDR environment files load as they are with `assets.loadEnvironment`, or as prefiltered KTX2 from `bunx @null3d/cli assets env`.

## 8. Recipes

Toon shading with three bands:

```ts
const toon = materials.shader({
  uniforms: { bands: 3, shadowColor: '#303050', lightDirection: [-0.5, -1, -0.3] },
  wgsl: /* wgsl */ `
    struct Uniforms { bands: f32, shadowColor: vec3f, lightDirection: vec3f }

    fn surface(input: SurfaceInput) -> Surface {
      var s = defaultSurface(input);
      let ndl = max(dot(input.normal, -normalize(material.lightDirection)), 0.0);
      let band = floor(ndl * material.bands) / max(material.bands - 1.0, 1.0);
      s.emissive = mix(material.shadowColor, s.baseColor, band);
      s.baseColor = vec3f(0.0);      // no diffuse light; emissive carries the bands
      s.roughness = 1.0;
      return s;
    }`,
});
```

Matcap, with `camera.view`:

```ts
const matcap = materials.shader({
  textures: { matcap: await assets.loadTexture('/tex/matcap-clay.ktx2', { colorSpace: 'srgb' }) },
  wgsl: /* wgsl */ `
    var matcap: texture_2d<f32>;

    fn unlit(input: SurfaceInput) -> vec4f {        // no lights, shadows or reflections
      let n = normalize((camera.view * vec4f(input.normal, 0.0)).xyz);
      let uv = n.xy * vec2f(0.5, -0.5) + 0.5;     // y flipped: WebGPU texture space starts at the top
      return vec4f(textureSample(matcap, matcapSampler, uv).rgb, 1.0);
    }`,
});
```

Clipping plane (section views):

```ts
const clipped = materials.shader({
  alphaMode: 'mask', alphaCutoff: 0.5,
  uniforms: { plane: [0, -1, 0, 1.2] },          // normal xyz, constant w, as in THREE.Plane
  wgsl: /* wgsl */ `
    struct Uniforms { plane: vec4f }

    fn surface(input: SurfaceInput) -> Surface {
      var s = defaultSurface(input);
      let d = dot(material.plane.xyz, input.worldPosition) + material.plane.w;
      s.alpha = select(1.0, 0.0, d < 0.0);                    // three.js clips where the distance is negative
      return s;
    }`,
});
```

Alpha map. three.js reads the G channel:

```ts
const leaf = materials.shader({
  alphaMode: 'mask', alphaCutoff: 0.5,
  textures: { alphaTex: await assets.loadTexture('/tex/leaf-alpha.ktx2', { colorSpace: 'linear' }) },
  wgsl: /* wgsl */ `
    var alphaTex: texture_2d<f32>;

    fn surface(input: SurfaceInput) -> Surface {
      var s = defaultSurface(input);
      s.alpha = s.alpha * textureSample(alphaTex, alphaTexSampler, input.uv).g;
      return s;
    }`,
});
```

## 9. Checking material parity

1. Compare with post-processing off and tone mapping matched. null3D defaults to punchy AgX, so a three.js side with `NoToneMapping` needs `post.set({ toneMapping: 'none' })` on the null3D side.
2. Compare one material type at a time, on a simple lit test view: a sphere and a plane under the scene's lights.
3. Read the diff image. Uniformly brighter or darker usually means color space, exposure or light units. Different highlight size means roughness mapping. Missing detail means a missing map, or a map with the wrong color space.
4. Expect two small differences, which need no fix. Highlights on small curved shapes are a little brighter and narrower, because null3D widens them by Filament's specular anti-aliasing, not by three.js's term. Grazing reflections on strong normal maps are darker, because null3D fades reflections that point below the surface. Both are always on, with no three.js mode (`concepts/lighting`).
5. Record accepted differences in the report, with the reason.
