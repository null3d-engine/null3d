# Custom shaders in null3D

All engine shaders are WGSL. The build translates them to GLSL for the WebGL2 path, so one source serves both backends. The null3D Vite plugin compiles the WGSL in your code: `.wgsl` files that you import, and template literals tagged `/* wgsl */`. The WebGL2 build sets the shader def `WEBGL2`. Engine docs: `guides/custom-shaders`, `shaders/surface-functions`, `shaders/builtins`, `shaders/wgsl-rules`, `shaders/library`.

Custom materials with surface functions, uniforms, vertex offsets, the built-in values and full shaders are built. So are textures, per-instance data, custom post effects and tone curves, and custom passes: scene, reflection and full-screen passes.

## Contents

1. Choose the kind of shader
2. Surface functions
3. Built-in values
4. Uniforms, textures and per-instance data
5. Vertex offsets and full shaders
6. Custom post effects and tone curves
7. Custom passes
8. Portable WGSL rules
9. Imports from the shader library
10. Debugging shaders

## 1. Choose the kind of shader

| Goal | Kind | Keeps lights, shadows, fog and instancing |
| --- | --- | --- |
| Change how a surface looks (color, roughness, patterns, dissolve, water) | Surface function | Yes |
| Move vertices (waves, wind, swelling) | Vertex offset, alone or with a surface function | Yes (shadows follow the offset) |
| Something the lighting model cannot express (holograms, custom lighting) | Full shader | No: you write everything |
| A full-screen image effect, or a tone curve of your own | Post effect or tone curve (section 6) | Not applicable |
| An extra render or compute step | Custom pass (section 7) | Not applicable |

Choose the first row that works. Surface functions keep working when the engine's lighting, shadows or backends change. The docs pages give the full contract: `shaders/surface-functions`, `shaders/builtins`, `guides/custom-shaders`.

A custom material takes one `wgsl` option: WGSL that the Vite plugin compiled, from a template literal right after a `/* wgsl */` comment or from a `.wgsl` import. That one WGSL holds every function of the material (`fn surface`, `fn vertexOffset`, `fn lobe`, `fn coverage` or some of them), because the plugin compiles each literal on its own at build time. A surface that shows its own color with no light declares `fn unlit(input: SurfaceInput) -> vec4f` (linear color and opacity) in place of `fn surface`: it keeps the uniforms, textures, row values and scene depth, and skips the lights, shadows and reflections, so heavy overdraw such as glows or splats costs a fraction of a lit pixel. The build refuses `surface` or `lobe` beside it. (`shaders/surface-functions`, Unlit surfaces) WGSL as plain text throws E1215.

The tagged literal has three traps:

- No `${...}`: the plugin compiles the WGSL before any code runs. Write each value in the WGSL, or pass it as a uniform.
- No shared functions between literals: each literal compiles alone. Two shaders that need one function, such as a water surface and an underwater effect that finds the same waterline, import it from a shared module of the project (section 9). Do not paste copies.
- No backquotes in WGSL comments: a backquote ends the literal.

## 2. Surface functions

The engine calls your function once per pixel and lights the result. `frontFacing` is true on the mesh's outside, also on an object with a negative scale, where the GPU's own front face is the inside.

```wgsl
// Declared by the engine (do not declare these yourself):
struct SurfaceInput {
  relativePosition: vec3f, // position relative to the camera; always precise
  worldPosition: vec3f,    // absolute world position; fewer digits far from the origin
  normal: vec3f,           // unit normal, or the face's with flatShading; faces the camera on the side away from the mesh's normals
  viewDirection: vec3f,    // unit direction from the surface toward the camera
  vertexColor: vec4f,      // vertex color with vertexColors on a mesh that has colors, else (1, 1, 1, 1)
  uv: vec2f,               // first UV set; meshes need UVs to draw with a custom material
  frontFacing: bool,       // true on the mesh's outside, the side its vertex normals face
};
struct Surface {
  baseColor: vec3f,        // linear RGB
  alpha: f32,              // with alphaMode: 'mask', pixels below alphaCutoff draw nothing
  metalness: f32,
  roughness: f32,          // perceptual roughness, as in glTF
  normal: vec3f,           // world space, unit length
  diffuseNormal: vec3f,    // lights the sun's diffuse and the ambient and hemisphere lights; starts as the mesh's normal
  ambientNormal: vec3f,    // lights the sky's light alone: ambient, hemisphere, environment, probes; starts as the mesh's normal
  emissive: vec3f,         // linear RGB, added after lighting
  occlusion: f32,          // 0 to 1; darkens the ambient light and irradiance
  occlusionDirect: f32,    // 0 to 1; how much occlusion also shades direct light in cracks; 1 for scanned stone, wood and ground; zero by default, and only WGSL that names it pays
  occlusionByMinimum: bool,  // true joins occlusion with screen-space occlusion by the smaller, not the product; for a baked occlusion
  irradiance: vec3f,       // baked light added to the ambient light, zero by default
  reflection: vec4f,       // light from the mirror direction in rgb, its share of the environment's reflection in a
  lobe: vec4f,             // four values that the engine passes to the material's fn lobe; zero by default
  shadowOffset: vec3f,     // where the sun's shadow lookup reads, relative to the point and in world space; zero reads the point itself
  lampOffset: vec3f,       // where point, spot and area lights light the point, relative to it; zero by default, and only WGSL that names it pays
  faceShade: f32,          // 0 to 1; 1 fades lights out before the lit side's edge, so triangles do not show under a normal map with shadowSide 'both'; only WGSL that names it pays
  sunlight: f32,           // 0 to 1, one by default; the share of the sun's light that the surface's own relief lets through, joined with the sun's shadow by the smaller; only WGSL that names it pays
  transmission: f32,       // share of the light behind that passes through; WGSL that sets it builds the see-through shaders
  transmissionColor: vec3f,  // linear color of the light that passes by transmission, so baseColor colors only the scattered light; starts as the material's color, and only WGSL that names it pays
  thickness: f32,          // depth of the volume under the point, in the mesh's own units
  diffuseTransmission: f32,      // share of the diffuse light that passes to the other side; WGSL that names it builds the shaders that light the back
  diffuseTransmissionColor: vec3f,  // linear tint of that light; the base color does not tint it. Holds the row's color already
  diffuseTransmissionNormal: vec3f, // the side that light shows on, where normal leans away from it, as on soft grass; starts as the mesh's normal, and only WGSL that names it pays
  clearcoat: f32,          // clear coat, 0 to 1; WGSL that names a layer field builds the layered shaders
  clearcoatRoughness: f32, // the coat's roughness
  clearcoatNormal: vec3f,  // the coat's normal, world space; starts as the mesh's normal
  sheenColor: vec3f,       // cloth and velvet glow, linear RGB; black gives none
  sheenRoughness: f32,     // how wide the sheen spreads
  iridescence: f32,        // how much a thin film tints the reflection, 0 to 1; the film's fields count as a layer field
  iridescenceIor: f32,     // the film's index of refraction, 1 or more
  iridescenceThickness: f32,  // the film's thickness in nanometers
};
fn defaultSurface(input: SurfaceInput) -> Surface;  // the material's own options
```

Your function, with exactly this signature (the build rejects another):

```wgsl
fn surface(input: SurfaceInput) -> Surface {
  var s = defaultSurface(input);
  // change fields of s here
  return s;
}
```

`defaultSurface` applies the material's standard options: color times vertex color, metalness, roughness, emissive and flat shading. A surface function therefore adjusts a standard look instead of rebuilding it. `set()` changes those options at any time.

```ts
const stripes = materials.shader({
  color: '#c0c4cc', roughness: 0.7,
  wgsl: /* wgsl */ `
    #import null3d::math::{remap}

    fn surface(input: SurfaceInput) -> Surface {
      var s = defaultSurface(input);
      let stripe = step(0.5, fract(input.uv.x * 12.0));
      s.baseColor = mix(s.baseColor, vec3f(0.05), stripe);
      s.emissive += vec3f(1.0, 0.35, 0.05) * stripe * remap(input.uv.y, 0.0, 1.0, 0.2, 1.0);
      return s;
    }`,
});
stripes.set({ roughness: 0.4 });
```

Materials from the same WGSL share one shader and its pipelines. Make one WGSL per look, and many materials from it. Each new WGSL, and each new set of fixed options on it, is one more program that a phone compiles on a first visit (`references/performance.md` section 13, "Content that costs builds").

`s.alpha` works with the material's `alphaMode`: `'mask'` draws nothing below `alphaCutoff`, `'hash'` draws a share of the surface that the alpha sets, and `'blend'` blends the surface over what lies behind it, in the transparent pass. A masked material cuts its shadow and its motion too, because its caster and its motion build run the same surface function with the same inputs. `alphaToCoverage` and the `'hash'` mode need WGSL that sets or reads `s.alpha`; without it they throw E1217.

To cut holes, prefer the mask over `discard`. WGSL that uses `discard` keeps its materials out of the depth prepass, so ambient occlusion does not see them. When one WGSL serves solid parts too, give their materials `discards: false`. Never set it on a material whose pixels do reach the `discard`: they stay black.

`SurfaceInput` also has `uv1`, `fragCoord` and `instance`. `uv1` is the second texture coordinates, or the first on a mesh with one set. `fragCoord` (`vec3f`) is the pixel from the top left, and its depth, 1 at the near plane. `instance` (`u32`) is the row in its batch, 0 for scene objects. `VertexInput` has `uv1`, `instance`, `colors`, `vertexRecord` and `tangent` too. `colors` is the mesh's vertex color, which a vertex offset reads as data, such as a branch index and a phase for wind. `vertexRecord` (`vec4f`) is the four numbers per vertex that `geometry.fromArrays({ targets })` gives, and `tangent` (`vec4f`) the mesh's tangent attribute. A mesh without the vertex colors, the vertex record or the tangent that the WGSL reads draws nothing with that material. Only WGSL that reads `uv1`, `colors`, `instance`, `vertexRecord`, `tangent`, `object.id` or the object's matrices pays for them. A read counts only from a value typed `SurfaceInput` or `VertexInput`. A field of your own struct with the same name, such as `tangent`, costs nothing.

Names: your WGSL shares a file with the engine's standard material. Do not declare a name that the standard material declares or imports. The build stops at your line with an error. The names include `SurfaceInput`, `Surface`, `VertexInput`, `surface_place`, `defaultSurface`, `shade`, `light_surface`, `frame`, `camera`, `object`, `material`, `FrameValues`, `CameraValues`, `ObjectValues`, `fill_builtins`, `engine_frame`, `material_row`, `load_material_uniforms`, `custom_value`, `VertexIn`, `VertexOut`, `vs`, `fs`, `FLAT_SHADING`, `SHADOW_CATCHER_FLAG` and `shadow_catcher`. They also include the library items it imports, such as `Material`, `InstanceIn`, `find_instance`, `clip_of`, `relative_position`, `world_normal`, `finish_exposed_material`, `finish_material`, `fogged`, `fragment_color`, `material_of`, `PbrMaterial`, `pbr_material`, `with_specular`, `dfg_lut`, `direct_light`, `indirect_diffuse`, `multiscatter_compensation`, `clustered_light` and `sun_shadow`, and where the WGSL reads them, `object_ids`, `affine_matrix` and `affine_normal_matrix`. Other library names, such as `brdf_ggx` or `PI`, stay free. Import library items by name (`#import null3d::noise::{fbm2}`), because a whole-module import reserves the module's name. No `enable` directives.

Imports: the engine adds WGSL after yours. An `#import` line cannot bind the name of an item that this WGSL declares or uses, such as `custom_value`, `load_material_uniforms` or `custom_texture_layers`. Its parameter names, such as `id`, stay free. The `u` of its numbers, such as `0u`, does not: an import reads that letter as a name.

### Habits that keep custom shading cheap

- Fade fine procedural detail before it shimmers. A pattern finer than a pixel aliases, and a higher resolution to hide it costs a whole frame's fill. Scale each octave by how fast its argument changes across a pixel, and call `fwidth` outside any branch that differs between pixels, as with `textureSample` (section 8):

  ```wgsl
  let w = fwidth(angle);                             // how much angle changes across one pixel
  height += sin(angle) * amplitude / (1.0 + w * w);  // this octave fades out where it would alias
  ```

- Compare a pattern that fades by `fwidth` on WebGL2 with `?gpu=compat`, from close by, on a mesh of many small triangles. If a grid of thin lines follows the triangle edges on WebGL2, `fwidth` jumps there. Work the size of a pixel out from `input.relativePosition`, `camera.viewProjection` and `frame.resolution` in its place. The water add-on's waterfall does this.
- Gate an idle effect behind one uniform test, such as `if (material.ripples > 0.0) { ... }`. Every pixel takes the same branch, so the idle effect costs one comparison.
- Give interaction effects a fixed number of uniform slots, such as three ripple centers, and reuse the oldest slot for a new tap. A material's uniforms are fixed when you create it, and a fixed count also caps the cost per frame.
- Work out sizes from the texture with `textureDimensions` or `textureNumLevels`, never from a number written for one size. When a preset loads a smaller texture, a constant written for the larger one samples the wrong level, and nothing reports it.
- Blend two prepared looks, such as day and night, with one eased uniform that the sketch sets with `material.setUniform`. Each frame then costs a mix, and nothing builds. Mix see-through colors premultiplied, or their edges darken halfway:

  ```wgsl
  let a = mix(day.a, night.a, t);
  let rgb = mix(day.rgb * day.a, night.rgb * night.a, t) / max(a, 1e-5);
  ```

- Animate shader motion from `frame.time` by default. It is the shader's own clock, so the sketch updates no uniform and makes no per-frame call for it.
- Motion that reads `frame.time` keeps moving under reduced motion, because the engine's clock runs on. When the request asks for reduced-motion control of decorative motion, do not read `frame.time`. Drive that motion from a uniform that the sketch advances, and stop advancing it while `preferences.reducedMotion` is true:

  ```ts
  const water = materials.shader({ wgsl: waves, uniforms: { phase: 0 } });  // the WGSL reads material.phase
  let phase = 0;
  // in onUpdate(dt):
  if (!preferences.reducedMotion) phase += dt;
  water.setUniform('phase', phase);
  ```

## 3. Built-in values

Globals that the vertex offset and the surface function both read (`shaders/builtins`):

| Name | Fields | Notes |
| --- | --- | --- |
| `frame` | `time`, `deltaTime` (seconds), `index` (u32, from 1), `lastFrame` (bool, true in the motion pass's call for the frame before), `resolution` (vec2f, pixels at the render scale, as `@builtin(position)` counts them) | The sketch's `time`; the held time in hold mode |
| `camera` | `position` (absolute world position), `viewProjection` (`mat4x4f`, from positions relative to the camera to clip space); `view`, `projection` (`mat4x4f`), `near`, `far` | `projection * view == viewProjection`; `view` is the rotation only; reversed depth, 1 at the near plane |
| `object` | `position` (the object's or instance's origin in the world); `values` (`vec4f`), `worldMatrix` (`mat4x4f`), `normalMatrix` (`mat3x3f`), `id` (`u32`) | `worldMatrix`'s translation is relative to the camera. `id` equals `mesh.shaderId` or `batch.shaderId`, and stays while the object lives |
| `material` | Your uniforms, as `struct Uniforms` declares them | See section 4 |

A vertex offset and a surface function read the scene camera's `camera` and `frame.resolution` in a shadow pass, as they do on screen. A full shader reads zeros for the object's matrices and id.

The engine renders relative to the camera. `input.relativePosition` is therefore exact near the camera, even in very large worlds. Use it for distances, fades and view-dependent effects. The world position of the input, `camera.position` and `object.position` are absolute. Far from the origin they hold fewer digits (1 mm steps at 10 km), so keep world-space patterns coarse there.

## 4. Uniforms, textures and per-instance data

Uniforms are built, and so are textures and per-instance data. The WGSL declares the uniforms once, as `struct Uniforms`, and reads them from `material`. The `uniforms` option gives their first values by field name, and a uniform without one starts at 0:

```ts
materials.shader({
  uniforms: {
    speed: 1.5,                 // f32
    tint: '#88ccff',            // vec3f, converted from sRGB to linear
    offset: [0, 0],             // vec2f
  },
  wgsl: /* wgsl */ `
    struct Uniforms { speed: f32, tint: vec3f, offset: vec2f }

    fn surface(input: SurfaceInput) -> Surface {
      var s = defaultSurface(input);
      s.baseColor *= material.tint;
      return s;
    }`,
});
```

Example: a dissolve effect, which needs alpha modes too.

```ts
const dissolve = materials.shader({
  alphaMode: 'mask', alphaCutoff: 0.5,
  uniforms: { progress: 0, edgeColor: '#ff6a00' },
  wgsl: /* wgsl */ `
    #import null3d::noise::{fbm2}

    struct Uniforms { progress: f32, edgeColor: vec3f }

    fn surface(input: SurfaceInput) -> Surface {
      var s = defaultSurface(input);
      let n = fbm2(input.uv * 8.0, 4u) * 0.5 + 0.5;
      s.alpha = step(material.progress, n);
      let edge = 1.0 - smoothstep(0.0, 0.05, n - material.progress);
      s.emissive = material.edgeColor * edge * 4.0;
      return s;
    }`,
});
// later: dissolve.set({ progress: 0.6 });
```

- `set()` changes only the uniforms you pass, cheaply at any time, and the others keep their values. It takes standard values in the same call.
- TypeScript types the `uniforms` option and `set()` from the struct. A misspelled name or a value of the wrong kind fails the type check, so run it after you edit the WGSL. For tagged WGSL, keep the literal in a `const` or write it in the call: a variable typed `string` hides the struct, and then any name passes. A `.wgsl` file gets its types from the `.wgsl.d.ts` declaration that the Vite plugin writes beside it, so commit that file. Type a list of values with `UniformValues<typeof wgsl>`, or `ShaderValues<typeof wgsl>` for `set()`, because a plain array literal widens `[0, 1]` to `number[]`. (`guides/custom-shaders`, Typed uniforms)
- Field types: `f32`, `i32`, `u32` (numbers; whole numbers for the integers), `vec2f`, `vec3f`, `vec4f` (arrays). A `vec3f` also takes a color string or hex number, converted from sRGB to linear. Arrays are used as given. Float numbers run from about -3.4e38 to 3.4e38 (finite as 32-bit floats); E1216 past that.
- The fields fit in 32 numbers, less one for each texture; each `vec3f` and `vec4f` starts a group of four. The build rejects other types and fields past the limit.
- No field may have the name of a standard value that `set()` changes, such as `color`, `opacity`, `metalness`, `roughness`, `emissive`, `ior`, `alphaCutoff` or `transmission`. The engine throws E1216 for one. A wrong name or value in `uniforms` or `set()` throws E1216.
- Per-instance data: `createInstances(mesh, count, { material, values: true })` gives each row four floats in `batch.values`, which the WGSL reads as `object.values` in `vertexOffset` and `surface`. Objects and rows without values read zeros. `colors: true` tints each row through `input.vertexColor`, with no WGSL. (`concepts/instances`, Per-row values)
- A material with a `vertexOffset` casts shadows that follow the offset, so swaying grass casts swaying shadows. Its shadows draw again in every frame, as moving objects' do.
- Give swaying grass and other thin, crowded blades `contactShadows: false`. Contact shadows take each blade for a solid wall, so the blades turn dark and grainy and shimmer as they sway. They keep the shadow map's shadows, and the ground keeps the short shadows at their roots. (`concepts/shadows`, Contact shadows)

Textures: declare each one as `var name: texture_2d<f32>;`, with no `@group` or `@binding`, and pass it by name in the `textures` option. The engine declares its sampler as `nameSampler`, with the texture's `wrap` and `filter` options:

```ts
const worn = materials.shader({
  color: '#b0b4b8',
  textures: {
    detail: await assets.loadTexture('/tex/detail.ktx2', { colorSpace: 'srgb', wrap: 'repeat' }),
    wear: await assets.loadTexture('/tex/wear.png', { colorSpace: 'linear' }),
  },
  wgsl: /* wgsl */ `
    var detail: texture_2d<f32>;
    var wear: texture_2d<f32>;

    fn surface(input: SurfaceInput) -> Surface {
      var s = defaultSurface(input);
      s.baseColor *= textureSample(detail, detailSampler, input.uv * 4.0).rgb;
      s.roughness = mix(s.roughness, 0.25, textureSample(wear, wearSampler, input.uv).r);
      return s;
    }`,
});
```

- Pass a texture straight to a texture function. These take one: `textureSample`, `textureSampleLevel`, `textureSampleBias`, `textureSampleGrad`, `textureGather`, `textureLoad`, `textureDimensions`, `textureNumLevels`, `textureNumLayers`. The engine stores textures as layers of texture arrays and adds the layer to each call. So the build rejects a texture passed to a function of your own. `textureSampleBaseClampToEdge` does not work; use `textureSampleLevel` at level 0.
- `textureGather` draws on WebGPU only: WebGL2's shader language has no gather, so a material that uses it fails to link there. Read four texels with `textureLoad` where a material must draw on both paths.
- A vertex offset reads textures with `textureSampleLevel` or `textureLoad`, for height maps.
- Until its image is on the GPU, a texture samples as white, and so does a declared texture that the option leaves out. Multiply by textures, so the material looks right while they load.
- Up to 6 textures; each takes one of the uniforms' 32 numbers. Textures are fixed at creation. A texture has one layer, unless its declaration is a texture array.
- Texture arrays: declare `var name: texture_2d_array<f32>;` and pass a texture of several layers, such as `textures.fromData({ width, height, depth: 6, data })` or a KTX2 file of layers. The shader picks the layer after the coordinates: `textureSampleLevel(name, nameSampler, uv, layer, 0.0)`. The layers are the texture's own, from 0 to its depth less 1, so one array serves a set of facade or window images and each pixel picks one. `textureNumLayers(name)` gives the layer count. A texture of one layer serves too, and its layer is 0. One array takes one slot and one uniform number, as a 2D texture does.
- TypeScript checks the option's names against the WGSL's declarations; a wrong name or a value that is not a texture throws E1216 when it runs. Full shaders take no textures.

## 5. Vertex offsets and full shaders

Vertex offsets and full shaders are built. A vertex offset moves vertices in the mesh's own space before the engine applies transforms and instancing. It goes in the same WGSL as the surface function, and reads the same uniforms:

```wgsl
struct Uniforms { height: f32 }

fn vertexOffset(input: VertexInput) -> vec3f {
  // VertexInput: position, normal, uv, in the mesh's own space; uv1, colors, instance, vertexRecord and tangent where the WGSL reads them
  let w = sin(input.position.x * 2.0) * material.height;
  return vec3f(0.0, w, 0.0);
}
```

- Exactly this signature; the build rejects another.
- Normals stay the mesh's own. Use `flatShading: true` to light faces by their moved positions, or bend `s.normal` in the surface function.
- Shadows follow the moved vertices, and draw again in every frame. A material whose offset follows only the view that draws the object, such as a card that turns toward the camera, takes `castsStill: true`: its casters then hold their shadow while the light stands still, and far shadow cascades stay cached.
- Vertices that move outside the mesh's bounding sphere can be culled wrongly. Give the object a sphere that holds them with `mesh.setBounds(center, radius)`, at setup, because the call rebuilds the draw tables.
- For a part that swings about a pivot, such as a sign or a branch, center the sphere on the pivot. Give it a radius that reaches the tip at full swing, so one call at setup covers every pose.
- The offset is in the mesh's own space. To push vertices along a world direction, such as the wind's, turn that direction into the mesh's space. For an object made of a position, a rotation and a scale, project it on the columns of `object.worldMatrix`, and divide by their squared lengths. That needs no inverse matrix, and the guard keeps an axis scaled to 0 from making the vertex NaN:

  ```wgsl
  let ax = object.worldMatrix[0].xyz;    // the object's scaled x axis, in the world
  let ay = object.worldMatrix[1].xyz;
  let az = object.worldMatrix[2].xyz;
  let w = material.wind;                 // a world direction, declared in struct Uniforms
  let local = vec3f(dot(w, ax) / max(dot(ax, ax), 1e-12),
                    dot(w, ay) / max(dot(ay, ay), 1e-12),
                    dot(w, az) / max(dot(az, az), 1e-12));
  ```

- A raycast tests the mesh's own triangles where the object stands, so it misses what an offset moved. Pick a moving surface with `scene.pick`, which tests the pixels that the camera drew.

### Shadows of a custom material

A masked custom material cuts its shadow where its WGSL declares `fn coverage(input: SurfaceInput) -> f32`, or where it sets or reads the surface's alpha. Return the opacity of the point; the engine calls it in the material's caster builds, binds the same uniforms and textures, and drops the shadow texels under the material's `alphaCutoff`. A card that shows a baked tree then casts the crown's shape, not its quad. WGSL that declares a coverage function, or that sets or reads the surface's alpha, gets the caster builds, with a fragment stage on both GPU paths; a material with none of these casts its whole shape. A flat caster draws both faces: the shadow pass culls the front faces of single-sided geometry, so a single-sided quad casts nothing. Set `doubleSided: true` for one. The coverage is tested under the material's `alphaCutoff`, so the material takes the `mask` alpha mode, or `'blend'` with an `alphaCutoff` for its caster. A development build refuses coverage with neither (E1217).

A surface function moves where the sun's shadow lookup reads with `s.shadowOffset`, a world-space offset from the point. A stand-in card sets it to the surface that its stored depth shows, so its own cast does not fall on it. `defaultSurface` leaves it zero.

A full shader is WGSL with one `@vertex` entry point that takes an `InstanceIn`, and one `@fragment` entry point:

```wgsl
#import null3d::builtins::{fill_builtins, frame}
#import null3d::mesh::{InstanceIn, clip_position, find_instance, finish, world_normal}
#import null3d::vertex::{mesh_position}

struct Varyings { @builtin(position) clip: vec4f, @location(0) normal: vec3f }

@vertex
fn vs(@location(0) position: vec3f, @location(1) normal: vec3f, i: InstanceIn) -> Varyings {
  let found = find_instance(i);   // works on both GPU paths, for objects and instances
  let p = mesh_position(position); // the mesh's own value on every path, integer meshes too
  return Varyings(clip_position(found, p), world_normal(found, normal));
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4f {
  fill_builtins(vec3f(0.0));      // fills frame, camera and object for this stage
  let pulse = 0.5 + 0.5 * sin(frame.time);
  return finish(abs(normalize(in.normal)) * pulse, in.clip.xy);  // linear color in, output out
}
```

- Mesh locations: 0 position, 1 normal, 2 uv, 3 uv1, 4 tangent, 5 color, 6 joints (`vec4u`), 7 weights, 8 vertex record (`vec4f`, from `geometry.fromArrays({ targets })`). A mesh draws only with every attribute the shader reads.
- Read the position through `mesh_position`, and texture coordinates through `mesh_uv` and `mesh_second_uv` (`null3d::vertex`). WebGPU reads a mesh's plain integer attributes as fractions, and these scale them back.
- `null3d::mesh` gives `find_instance`, `clip_position`, `relative_position`, `world_normal`, `to_sun` and `finish`; positions are relative to the camera.
- An animated mesh needs no code in a full shader, because `find_instance` and the engine's skinning move its vertices on every GPU path. Do not take the joints and weights (locations 6 and 7) in the shader: with an animated mesh, WebGPU then stops the engine with E1404, and WebGL2 leaves the mesh out. Its levels of detail switch at once, without a fade.
- Full shaders get no lighting, shadows or fog, no standard values and no uniforms. Import `null3d::lighting` or `null3d::fog` helpers for your own.

## 6. Custom post effects and tone curves

An effect is a WGSL function that the engine calls for each pixel, in a full-screen pass. It runs on linear HDR color after the exposure, before bloom and the tone curve. Engine docs: `guides/custom-passes`, `api/post`.

```ts
const pulse = /* wgsl */ `
  struct Uniforms { strength: f32 }

  fn effect(input: EffectInput) -> vec4f {
    let d = distance(input.uv, vec2f(0.5));
    let v = 1.0 - uniforms.strength * (0.8 + 0.2 * sin(input.time * 2.0)) * d * d * 2.0;
    return vec4f(input.color.rgb * v, input.color.a);
  }`;

const vignette = post.addEffect({ wgsl: pulse, uniforms: { strength: 0.35 } });
post.setEffectUniform(vignette, 'strength', 0.5);   // allocates nothing; fine every frame
post.removeEffect(vignette);
```

- Exactly `fn effect(input: EffectInput) -> vec4f`; the build rejects another signature.
- `EffectInput` has six fields:
  - `color`: the pixel's linear HDR color, multiplied by coverage in alpha.
  - `uv`: (0, 0) at the top left, (1, 1) at the bottom right.
  - `pixel`: the pixel's center, in pixels from the top left.
  - `size`: the render size in pixels.
  - `time`: the sketch time in seconds.
  - `layer`: the array layer the draw writes, from 0; an effect writes 0.
- Other pixels: `effectColor(uv)` reads with a linear filter, and `effectPixel(vec2i)` reads one pixel exactly. Both clamp to the image's edge.
- Depth: `effectDepth(uv)` (1 near, 0 far, 0 where nothing drew), `effectViewPosition(uv)` (z negative in front) and `effectDistance(uv)` (world units along the view). Calling one makes the effect read depth, on all three GPU paths.
- Uniforms: `struct Uniforms`, read as `uniforms.name`, with the types and the 32-number limit of section 4. TypeScript types `uniforms` and `setEffectUniform` from the struct.
- Textures: `var name: texture_2d<f32>;` with the `textures` option, sampled as `textureSampleLevel(name, nameSampler, uv, 0.0)`. Each takes one uniform number, at most 6. A render pass's texture holds its bottom row first: sample it at `effectPassUv(input.uv)`; a reflection pass's texture on the HDR WebGPU path starts at the top row, so sample it at `input.uv` (`api/post`). An effect with textures draws in a pass of its own.
- Library imports work: `#import null3d::noise::{random2}`. Do not declare `uniforms`, or names that start with `effect`.
- The engine adds WGSL after an effect or a tone curve. An `#import` line cannot bind the name of an item that this WGSL declares or uses, such as `effect_value`, `effect_value_at`, `custom_texture_layers` or `EffectInput`. Its parameter names, such as `slot` or `color`, stay free, but not the `u` of its numbers, such as `0u`. Import the item with `as`, or import its module and call the item by the module's name.
- `order` sets the run order, lowest first; ties run in the order added. At most 8 effects; a ninth throws E1213.
- A full-screen pass reads and writes 8 bytes per pixel. An effect that reads only its own pixel joins the pass of the effect before it, at every render scale. The last pass folds into the final pass only while bloom, depth of field, FXAA and sharpening are off. A render scale that can drop below the whole canvas also stops the fold. An effect that calls `effectPixel` or `effectColor` starts a pass of its own, so put neighbor reads first in a chain. Add effects before the first frame. On WebGL2 in Chrome on Android, which cannot compile shaders in the background, effects added later draw a pass each.
- Effects need HDR color, as bloom does. In compatibility mode with MSAA, the first effect moves the engine to HDR with FXAA. On a WebGL2 device with no float target they stay off, with a warning in development builds.
- Return premultiplied color: keep `input.color.a`, and multiply colors you mix in by it, as `mix(c.rgb, fogColor * c.a, t)` does.
- A new effect starts to draw a few frames after `addEffect`, once its pipeline builds. An effect that must show at a moment, such as when the camera dips under water, is added a little before. For example, add it when the camera comes within 0.6 m of the water, and remove it once the camera is 1 m above.
- An effect that depends on where the camera is, such as under water, decides per pixel. Find where the pixel's line of sight leaves the near plane, from the camera's position, axes, `fov` and `near` passed as uniforms, and test that point. For a camera under a parent, read the position and the turn with `getWorldPosition` and `getWorldQuaternion` in `onLateUpdate`; in the setup and the first `onUpdate` they give the origin and no turn. Its parents keep a scale of 1. A test of the camera's own height leaves a strip at the waterline without the effect. The full example: `guides/custom-passes`, "Example: under the water".

### A lens look: grain, fringes, a streak and a speed blur

Four effects that draw their own neighboring reads cost four full-screen passes. Write them as one
effect, or copy the lens-kit example add-on, which sets the core's grade, sharpening and vignette
from one look and draws the marks in a single effect. Engine docs: `guides/lens-kit`.

- Each mark reads a value that is 0 or more and off at 0, so a pixel costs only the marks that the
  look uses. A look with every mark at 0 adds no effect, which is how a grade alone costs no pass.
- The fringes and the speed blur call `effectColor`, so the effect draws a pass of its own. Keep it
  last in the chain, where its neighbor reads land on the frame's finished color.
- A streak must not blur the picture again. Bloom already thresholded and blurred the bright parts,
  so read a level of its chain with `effectBloom` and spread that sideways: `post.addEffect({ wgsl,
  bloomLevel: 2 })`. Without bloom the streak reads black. A level's width is a share of the
  picture's shorter side, so space the reads by such a share, for example
  `min(input.size.x, input.size.y) / 360.0` pixels. Reads a fixed number of pixels apart show
  stripes and a hard edge on a small picture.
- Grain on linear HDR color reads weaker than the same value on display color, because the tone
  curve lifts the shadows. Tune it against the final picture, not against a display-color reference.
- Seed grain from an integer hash of `input.pixel` and the time, never from a sine, and step the
  time at the film rate (`floor(input.time * 24.0)`) so the grain does not crawl with the frame rate.
- A value that fixes the effect's shape, such as `bloomLevel`, is read when the effect is made.
  Change it by removing the effect and adding it again.

A custom tone curve replaces the built-in curves in the final pass:

```ts
const reinhard = /* wgsl */ `
  fn toneCurve(color: vec3f) -> vec3f {
    return color / (vec3f(1.0) + color);
  }`;

post.set({ toneMapping: reinhard });   // post.set({ toneMapping: 'aces' }) returns to a built-in curve
```

- Exactly `fn toneCurve(color: vec3f) -> vec3f`. The input is exposed linear color after bloom. The engine clamps the result to 0 to 1, then encodes sRGB, dithers and grades.
- A curve takes no uniforms. It needs HDR color, as effects do; on a device with no HDR target the built-in curve stays.

## 7. Custom passes

A scene pass draws the scene from another camera into a texture, which any material shows:

```ts
const map = render.addPass({ kind: 'scene', camera: mapCamera, writes: 'minimap', size: [256, 256] });
const screen = materials.unlit({ map: textures.fromPass(map) });   // or a custom material's texture
```

- The texture holds linear color after the exposure, upright with v = 0 at its bottom row. Below Ultra it has no edge smoothing: FXAA smooths the canvas alone. This holds for reflection passes too. Where steps show, ask for `antialias: 'msaa'`, or give a scene pass a `size` twice as large each way as it shows on screen.
- A pass runs only while a texture shows it. It never draws objects that show its own texture, or the texture of another scene pass that it does not name in `reads`. A texture made before the scene draws, such as the wind's, needs no name: plants that read it show in every mirror.
- The graph checks every change at once: a missing `reads` name throws E1502, and a pass that reads its own texture E1504. `render.dumpGraph()` prints the compiled graph as Graphviz DOT text.
- A full-screen pass runs an effect's WGSL (`fn effect`) over a texture of its own: `render.addPass({ kind: 'fullscreen', wgsl, writes, size or scale, input, textures, uniforms })`. `input.uv`, `pixel` and `size` are the pass's own. `input: 'sceneColor'` or `'outlineMask'` gives `input.color`, `effectColor` and `effectPixel` an image, and places the pass after the camera's passes; a pass with no input runs before them, so name the image on every pass of a chain that a scene image starts. `effectInputSize()` gives that image's size. `render.setPassUniform` changes a uniform. Use a pass for blur steps, mask edges and GPU-painted textures that materials or effects read. Docs: `api/render`, `guides/custom-passes`.
- A compute pass (`kind: 'compute'`) declares its own bindings, and its textures are texture arrays that other textures of the same size share. Read the first texture at the layer `i32(block.u7.w)`, the second at `i32(block.u7.z)`, and never at a fixed layer 0. The number is -1 until the texture is on the GPU: return then. Materials, effects and full-screen passes get the layer without your help. Docs: `api/render` (What the shader declares).

A reflection pass draws the camera's view mirrored across a plane, for water and polished floors. A surface function reads it where the surface shows on the screen:

```wgsl
#import null3d::reflection::{reflection_uv}
var mirror: texture_2d<f32>;    // textures: { mirror: textures.fromPass(pass) }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, reflection_uv(clip, vec2f(0.0)), 0.0).rgb, 1.0);
    return s;
}
```

- The engine lights `s.reflection.rgb` as the light from the mirror direction, in place of that share of the environment's reflection, so Fresnel and metalness weigh it. For ripples, read the texture with `rippled_reflection(camera.viewProjection, input.relativePosition, s.normal, planeNormal, reach)`: the rippled and the plane's world normals, and about how far the mirrored things stand from the surface. Sample at its `xy`, and use its `z`, the share of the mirror that counts, as the reflection's alpha.
- Roughness does not blur it. Docs: `api/render`, `shaders/surface-functions`, and the water recipe in `guides/custom-passes`.

Grass and leaves lit from behind: give the custom material `diffuseTransmission` at creation and `doubleSided: true`, and set `s.diffuseTransmission` and `s.diffuseTransmissionColor` in the surface function, such as more at the blade's tip and the base color brightened. Shadows fall on that light. Docs: `api/material-layers` (Light through thin surfaces), `shaders/surface-functions`.

Water that shows its bed: give the custom material `transmission: 1`, `thickness` (the water's depth), `ior: 1.33` and an `attenuationColor`, and set `s.transmission = 1.0` with a rippled `s.normal` in the surface function. The ripples bend the bed that shows through. Only opaque objects show through. Docs: `api/material-layers` (Transmission), `shaders/surface-functions`.

Depth behind a blended sheet: declare `sceneInputs: ['sceneDepth']` and read `sceneDistance(uv)` or `sceneDepth(uv)` in the surface function, with `uv = input.fragCoord.xy / frame.resolution`. The water's depth is the gap between the sheet and the surface behind it: convert `input.fragCoord.z` with `engine_frame.camera_range` and subtract it from `sceneDistance(uv)`. Fade `s.alpha` over a band at the end of that gap, with foam where it closes, so the shore ends softly instead of on the sheet's edge. A sheet in the opaque pass, or in a scene or reflection pass, reads 0, the far plane. The material takes up to six textures of its own, also when it reads the depth, so a foam map or a mirror joins it. Docs: `api/materials` (The scene behind a surface), `shaders/surface-functions` (The scene's depth).

Water that the camera can go under: give the material `doubleSided: true`, or the surface does not draw from below. Branch on `input.frontFacing`, which is false on the side away from the mesh's outside. There, turn a ripple normal that the function built so it faces down. Set `s.reflection` to zero, since a reflection pass holds the world above. Use a thin `s.thickness`, such as 0.05, with `s.transmission` near 1. A custom effect gives the view under the water its tint (section 6). Docs: `shaders/surface-functions` (Water seen from below), `guides/custom-passes` (Example: under the water).

## 8. Portable WGSL rules

These rules come from the capabilities browsers report; `shaders/wgsl-rules` lists them in full. The build rejects a shader that breaks rule 1, 2, 4, 9 or 11, and warns on rule 10, with the file, line and column. It cannot check rules 3, 5 and 6, so test on each GPU path.

1. Use only these WGSL language features: `packed_4x8_integer_dot_product`, `pointer_composite_access`, `readonly_and_readwrite_storage_textures`. They are the three that Chrome, Safari and Firefox all report.
2. Write flat interpolation as `@interpolate(flat, either)`; compatibility mode accepts no other flat form.
3. Stay within these limits unless you check capabilities first. Vertex shaders: 16 attributes, built-ins included in compatibility mode, and no storage buffers. Fragment shaders: 4 storage buffers. Each stage: 16 sampled textures and 16 samplers, and 15 values passed between stages. Uniform data: 16 KB per binding. Compute: workgroups of at most 128 invocations, and 16 KB of workgroup memory. Textures: up to 4096 pixels.
4. Do not use `f16`. The build rejects it, as it rejects every optional WebGPU feature, such as `enable subgroups;`. Write the math in `f32`.
5. Do not read 32-bit float textures with filtering. Filtering them is an optional GPU feature, and some devices, such as iPads, lack it. Use `textureLoad`, or 16-bit float textures.
6. Keep `textureSample` in uniform control flow, or use `textureSampleLevel` inside branches that differ between pixels. Chrome rejects the shader otherwise. `dpdy` has the opposite sign on WebGPU and WebGL2, so multiply a normal map's frame that you build from `dpdx` and `dpdy` by `sign(dot(cross(dpdx(relativePosition), dpdy(relativePosition)), normal))`, or the light falls on the wrong side of each bump. On a two-sided material, also multiply the frame by `select(-1.0, 1.0, input.frontFacing)`: a bump on the mesh's outside is a hollow on its inside.
7. WGSL's `%` on floats keeps the sign of the left operand, like C, so `-1.5 % 1.0` is `-0.5`, on both backends. For GLSL-style `mod`, write `x - y * floor(x / y)`. On integers, keep both values zero or more, or use `u32`: WebGL2 leaves `%` undefined for negative values.
8. No storage buffers or storage textures in vertex shaders: per-instance data arrives as vertex attributes.
9. Do not copy an array out of a uniform buffer: no `let` or by-value argument of an array, or of a struct that holds one. Some phone GPUs leave the copy's arrays empty on WebGL2. Read one element at a time, such as `params.weights[i]`.
10. Do not call `atomicCompareExchangeWeak`. Safari 27.0 cannot compile it, so the shader fails on Apple devices with that version. Later Safari 27 releases can fail the same way until they include WebKit's fix, so test each Safari version you support. The build warns but still builds it. To claim a slot, store into a free slot with `atomicStore`, call `workgroupBarrier()`, then read which value the slot holds with `atomicLoad`. `atomicExchange`, `atomicMin` and `atomicMax` also work everywhere.
11. Do not name anything `gl`, or with a name that starts with `gl_`. GLSL ES reserves names that start with `gl_`, and the WebGL2 build turns the second of two names `gl` in one shader into `gl_1`. The build rejects such a shader and names it.

## 9. Imports from the shader library

```wgsl
#import null3d::noise::{simplex3, fbm3}
#import null3d::color::{srgb_to_linear}
```

The build resolves imports before translating, and adds only the functions the shader calls. Names are snake_case, as in WGSL. `shaders/library` lists every function of these modules with its signature. The modules:

- `null3d::math`: constants such as `PI`, `modulo` with GLSL's sign rule, `remap` and rotations.
- `null3d::noise`: integer hashes, `random`, and value, Perlin, simplex, Worley and fractal noise. Each noise has a 2D and a 3D form, such as `simplex2` and `fbm3(p, octaves)`. The hashes give the same bits on every GPU, so a pattern looks the same everywhere.
- `null3d::color`: `srgb_to_linear`, `linear_to_srgb`, `luminance`, HSV, and the tone mapping curves `tone_map_aces`, `tone_map_agx`, `tone_map_agx_punchy` and `tone_map_neutral`.
- `null3d::lighting`: `lambert`, and the physically based functions of glTF's metallic-roughness model, such as `brdf_ggx`, `pbr_material` and `direct_light`.
- `null3d::fog`: the curves `fog_linear`, `fog_exp2` and `fog_exponential`. `fog_linear` is a smooth step from 0 at `near` to 1 at `far`, and `fog_exp2` is `1 - exp(-(density * distance)^2)`. Pass each curve the point's straight-line distance from the camera, as the engine does, so the fog stays put as the camera turns. The module also has `fog_height_ratio`, which thins the fog with height, `fog_color`, which adds the sun's glow, and `apply_fog`.
- `null3d::vertex`: instance transforms, `transform_normal` for uneven scale, and `to_clip`.
- `null3d::depth`: `linear_depth` and the view-z conversions for the engine's reversed depth, which hold on both GPU paths. `toward_camera` gives the direction from a view-space position to the camera, for a perspective or an orthographic camera.
- `null3d::relief`: parallax through a height texture that your own loop reads, for deep joints in flat stone. `var m = relief_start(uv, dx, dy, normal, viewDirection, dpdx(relativePosition), dpdy(relativePosition), depth); while m.steps > 0u { relief_step(&m, <height at relief_at(m)>); }`, then read the maps at `relief_uv(m)`. For the joints' shade, do the same with `relief_shadow_start(m, to_sun())`, `relief_shadow_at` and `relief_shadow_step`, and set `s.sunlight = relief_light(shade)`. Heights run from 0 to 1, depth is in world units, and the relief flattens and stops its reads by itself where it is finer than a pixel. Read with `textureSampleGrad`. `shaders/surface-functions` has the full example.
- `null3d::sdf`: signed distances of shapes, and ways to combine them.
- `null3d::bend`: `bend_waves(place, time)`, the slow waves that bend a picture seen through water or hot air. An effect adds them, times a small strength, to the place that it reads the picture at.
- `null3d::air`: the wind add-on's steady air, for a material that reads the wind field. `wind_reading(base, gust, swirl, sent, surge, time)` makes a `WindAir` from `wind.field.air`, and `wind_steady(air, place)` gives the air at a world place. Copy `wind_sample` from `@null3d/wind`'s `shaders/field.wgsl` to read the field's texture too. Import the items by name: `#import null3d::air::{WIND_FULL_HEIGHT, WindAir, wind_reading, wind_steady, wind_surge}`.

A full shader also imports `null3d::builtins` and `null3d::mesh`; section 5 gives their calls.

Importing a module whole reserves its name. After `#import null3d::color`, no variable, parameter or field can be called `color`. Import items by name, as above, to keep the name free.

### Share WGSL between the project's own shaders

Put functions, structs and constants that more than one shader needs in a `.wgsl` file of their own, and list it in the Vite plugin's `shaders.modules` option. (`guides/custom-shaders`, "Share functions between shaders")

```wgsl
// shaders/bump.wgsl
#define_import_path site::bump
#import null3d::noise::{fbm2}

fn bump_height(uv: vec2f) -> f32 {
    return fbm2(uv * 8.0, 4u);
}
```

```ts
// vite.config.ts: paths are relative to Vite's root
null3d({ shaders: { modules: ['shaders/bump.wgsl'] } });
```

Each material, effect, tone curve, sky layer or full shader then writes `#import site::bump::{bump_height}`. The rules:

- Put the `#define_import_path` line above the module's imports and code. Only blank lines, comments and WGSL directives such as `requires` go above it, and each directive must. Choose any path that does not start with `null3d::`, and give each file its own.
- A module may import engine modules and other listed modules, but not in a circle.
- A module declares no uniforms, storage buffers, textures or samplers: the compiler refuses each one at its line. Read or sample in the shader that draws, and pass the value to the module's function.
- A module declares no `var<private>` either: effects and tone curves that import it join into one shader, where they would share the variable. Declare it in the shader that uses it, and pass a pointer (`ptr<private, T>`) to the module's function. It can start from the module's constant or have the module's struct as its type.
- No `alias`, no double underscore in a name, and no struct field whose name ends in a digit or an underscore.
- The engine adds WGSL after a material, an effect or a tone curve. That shader's `#import` lines cannot bind the name of an item that this WGSL declares or uses, such as `custom_value` or `effect_value`. The error names the import line and the module's line. A sky layer or a full shader gets nothing after its WGSL.
- Do not import a listed module from TypeScript. Add `?raw` to read its text.
- The error "no module has the import path" means that the path is misspelled or the file is not in `shaders.modules`.
- An add-on that ships `.wgsl` files cannot use this: the installing project does not list the add-on's modules.

## 10. Debugging shaders

- A shader error stops Vite with the file, line and column. It shows in Vite's overlay and the terminal on the dev server, and in the output of `vite build`. On the dev server, a custom material's builds compile when a page first draws with them, so WGSL under a feature's `#ifdef` shows its error only then, and `vite build` checks them all. Fix the WGSL; never edit generated GLSL. (`guides/custom-shaders`)
- The plugin caches each compiled shader in `node_modules/.cache/null3d-shaders`, so a later build compiles only what changed. Set `NULL3D_NO_CACHE=1` to ignore the cache. (`getting-started/install`, "Builds")
- A surface function's error names its own line in your file. An error that says it is in the engine's standard material usually comes from a name clash or a whole-module import.
- Output an intermediate value as color: `s.emissive = vec3f(n); s.baseColor = vec3f(0.0);` shows `n` directly.
- `debug.view('normals')` and `debug.view('overdraw')` show normals and overdraw for the whole scene, in development builds. A debug view ignores custom shaders.
- Shader hot reload: on the dev server, an edit to a `.wgsl` file reaches the running page without a reload. So does an edit to only the WGSL of tagged literals in a script, and an edit to a shared module, which updates every shader that reaches it. The old shader draws until the new one builds. A WGSL error shows in Vite's overlay and the page keeps the last shader that compiled. A broken file stops only its own update, so the other shaders that reach an edited module still update. These changes go to Vite's own update, which reloads the page unless your code accepts it with `import.meta.hot.accept`: a material's uniforms, textures or vertex attributes, other code in the script, and a whole shader. So does a vertex offset that you add or remove, and a new or dropped read of the scene's depth, `s.alpha`, `instance` or `object.id`. So does an edit to a custom post effect or tone curve, and an edit to WGSL that compiles to the same shader as another file's or literal's, as both draw with one shader. A `.wgsl` file that several modules import is one place, and its edits still update live. (`guides/custom-shaders`)
- Check both backends: `?gpu=webgl2` runs the translated shaders.
