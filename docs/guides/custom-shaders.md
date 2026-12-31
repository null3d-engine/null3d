---
id: guides/custom-shaders
title: Custom shaders
summary: "WGSL in sketch code; shader errors; surface functions; full shaders; functions that shaders share; uniforms, textures and typed materials; hot reload."
---

# Custom shaders

You write each null3D shader once, in WGSL. The null3D Vite plugin compiles the WGSL in your code while Vite serves or builds the project. Each shader becomes WGSL for WebGPU and GLSL ES 3.00 for WebGL2, so the page never downloads a shader translator. The examples on this page tag WGSL with a `/* wgsl */` comment. [WGSL in sketch code](#wgsl-in-sketch-code) gives the two forms and the rules of the tag. The plugin's entry is [index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts), and the WGSL contract is in [material.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/material.rs).

<details>
<summary>Technical details: Custom shaders at a glance</summary>

```mermaid
flowchart LR
    file["A .wgsl file<br/>that a module imports"] --> plugin["The null3D Vite plugin<br/>in vite and vite build"]
    literal["A template literal<br/>tagged as WGSL"] --> plugin
    plugin --> wgsl["WGSL for WebGPU"]
    plugin --> glsl["GLSL ES 3.00 for WebGL2"]
    plugin -. "a problem" .-> error["An error at the file,<br/>line and column"]
```

</details>

## Custom materials

A custom material keeps the engine's lighting and changes how its surface looks. Its WGSL declares a surface function, which fills a surface record for each pixel. `materials.shader` takes the compiled WGSL and every option of `materials.standard`:

```ts
// sketch.ts
const rings = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let ring = step(0.5, fract(input.uv.y * 6.0));
    s.baseColor = mix(s.baseColor, vec3f(1.0), ring);
    return s;
}
`;

// In the setup:
const red = materials.shader({ wgsl: rings, color: '#e04040', roughness: 0.5 });
```

The WGSL can declare these:

- Uniforms, as `struct Uniforms`, which the shader reads as `material.name`. `set()` changes them at any time. `setUniform(name, value)` changes one every frame, and allocates nothing. [Uniforms](../shaders/surface-functions.md#uniforms) describes them.
- Textures, as `var name: texture_2d<f32>;`, and texture arrays, as `var name: texture_2d_array<f32>;`. The `textures` option gives them. [Textures](../shaders/surface-functions.md#textures) describes them.
- A vertex offset, `fn vertexOffset`, which moves the mesh's vertices. [Vertex offsets](../shaders/surface-functions.md#vertex-offsets) describes them.
- A lobe, `fn lobe`, which adds specular beside the base lobe for the main directional light and for each point and spot light. The car paint's [paint.wgsl](https://github.com/null3d-engine/null3d/blob/main/examples/addons/car-paint/paint.wgsl) declares one.

Each WGSL is its own shader and its own pipelines ([Custom materials share shaders](../concepts/materials.md#custom-materials-share-shaders)). They are among the slowest to build on phones ([Pipelines on phones](start-time.md#pipelines-on-phones)), and a driver can refuse one ([E1307](../errors/E1307.md)).

[Surface functions](../shaders/surface-functions.md) describes the surface input, the surface record and `defaultSurface`. [Built-in shader inputs](../shaders/builtins.md) lists the values that every custom material reads, such as `frame.time`. The [custom shader inputs demo](https://github.com/null3d-engine/null3d/tree/main/examples/shader-inputs) makes 900 crystals from one custom material, and it declares a vertex offset.

## Full shaders

A full shader draws a custom material with WGSL of your own from end to end: a `@vertex` and a `@fragment` entry point. Use it for a look that the engine's lighting cannot give, such as a hologram. The engine gives a full shader its meshes, its instances and the frame's values, but no lighting, shadows or fog. A surface that only shows its own color keeps a custom material's uniforms, textures and scene depth with an [unlit function](../shaders/surface-functions.md#unlit-surfaces) instead.

The plugin takes WGSL as a full shader when its `@vertex` entry point takes an `InstanceIn`. The shader follows these rules:

- It has one `@vertex` and one `@fragment` entry point.
- The vertex entry point reads the mesh at the engine's locations, in the table below. A mesh draws only when it has every attribute that the shader reads.
- Pass the position through `mesh_position`, and texture coordinates through `mesh_uv` and `mesh_second_uv`, from `null3d::vertex`. They give the values that the mesh holds on every GPU path. WebGPU reads plain integer attributes as fractions, and these functions scale them back. Floats and normalized integers pass through unchanged.
- It finds its instance with `InstanceIn` and `find_instance` from `null3d::mesh`. On each GPU path, the engine gives each instance's transform in its own way, and these hide the difference.
- `null3d::mesh` also gives `clip_position(found, position)`, `relative_position(found, position)`, `world_normal(found, normal)` and `to_sun()`, the direction toward the main directional light. Positions are relative to the camera, as in the engine's own shaders.
- The fragment entry point writes its linear color through `finish(color, clip.xy)` from `null3d::mesh`, which prepares it for the engine's output. `finish` multiplies the color by the exposure, as the engine does with an unlit material's color.
- For color that the engine already exposed, such as the sum of the frame's lights, write it through `finish_exposed` instead.
- `fill_builtins(origin)` from `null3d::builtins` fills `frame`, `camera` and `object` in a stage. Pass the object's origin relative to the camera, or zero when the shader does not read `object`.
- An animated mesh needs no code of its own. On every GPU path, the joints move its vertices and turn its normals before `clip_position`, `relative_position` and `world_normal` see them. On WebGL2 `find_instance` puts the skin in the matrix that it finds, so leave the joints and weights at locations 6 and 7 to the engine. A shader that takes them itself must not draw an animated mesh: on WebGL2 the mesh stays out of the picture and the console says so, and on WebGPU the engine stops with [E1404](../errors/E1404.md).
- A mesh with [levels of detail](../concepts/lod.md#fading-between-levels) switches from one level to the next at once, and so does the edge of a draw distance. The fade between two levels needs code that a full shader lacks.
- The options for faces and depth apply, such as `doubleSided` and `depthBias`.
- The standard values, uniforms and textures do not reach a full shader. `vertexColors` and the `mask` alpha mode change nothing. The shader reads the colors and discards pixels itself. Gather every reason to drop a pixel in one variable and write one `discard`: with two tests, the engine's own line shader left black gaps in the surface behind it on a Pixel 7. The build stops at a texture that a full shader declares.
- A full shader that uses `discard` or writes `@builtin(frag_depth)` stays out of the [depth prepass](../concepts/quality-presets.md#the-depth-prepass), whose depth would not match its pixels.

| Location | Attribute | WGSL type |
| --- | --- | --- |
| 0 | Position | `vec3f` |
| 1 | Normal | `vec3f` |
| 2 | First texture coordinates | `vec2f` |
| 3 | Second texture coordinates | `vec2f` |
| 4 | Tangent | `vec4f` |
| 5 | Color | `vec4f` |
| 6 | Joints | `vec4u` |
| 7 | Weights | `vec4f` |

<details>
<summary>Technical details: a complete full shader</summary>

```ts
// sketch.ts
const hologram = /* wgsl */ `
#import null3d::builtins::{fill_builtins, frame}
#import null3d::mesh::{InstanceIn, clip_position, find_instance, finish}
#import null3d::mesh::{relative_position, world_normal}
#import null3d::vertex::{mesh_position}

struct Varyings {
    @builtin(position) clip: vec4f,
    @location(0) relative: vec3f,
    @location(1) normal: vec3f,
}

@vertex
fn vs(@location(0) position: vec3f, @location(1) normal: vec3f, i: InstanceIn) -> Varyings {
    let found = find_instance(i);
    let p = mesh_position(position);
    var out: Varyings;
    out.relative = relative_position(found, p);
    out.clip = clip_position(found, p);
    out.normal = world_normal(found, normal);
    return out;
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4f {
    fill_builtins(vec3f(0.0));
    let rim = 1.0 - abs(dot(normalize(in.normal), normalize(-in.relative)));
    let lines = step(0.5, fract(in.relative.y * 8.0 - frame.time));
    return finish(vec3f(0.2, 0.8, 1.0) * (rim * rim * 1.5 + lines * 0.25), in.clip.xy);
}
`;

// In the setup:
const ghost = materials.shader({ wgsl: hologram, doubleSided: true });
```

</details>

## WGSL in sketch code

The plugin compiles WGSL in two forms. The first is a `.wgsl` file that a module imports:

```ts
// sketch.ts
import glow from './shaders/glow.wgsl';
```

The import gives the compiled shader. To import the file's text instead, add `?raw` to the path, as Vite allows for any file.

The second form is a template literal after a `/* wgsl */` comment:

```ts
// sketch.ts
const glow = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let pulse = 0.5 + 0.5 * sin(input.uv.x * 12.0);
    s.baseColor = mix(s.baseColor, vec3f(1.0, 0.6, 0.2), pulse);
    return s;
}
`;
```

The plugin puts the compiled shader where the literal was. Your code therefore receives a compiled shader, although TypeScript still sees a string. TypeScript reads the uniforms from that string, as [Typed uniforms](#typed-uniforms) explains. The tag follows these rules:

- The comment comes directly before the literal. Spaces and line breaks may come between them.
- The literal cannot hold `${...}`. The plugin compiles the WGSL before any of your code runs, so write each value in the WGSL itself.
- Each literal compiles on its own. It cannot call a function from another literal, and code that joins strings cannot add one. Two shaders that need the same function, such as a water surface and an effect that finds its waterline, import it from [a shared module](#share-functions-between-shaders).
- A backquote ends the literal, in a WGSL comment too. Write names in WGSL comments without backquotes.
- The plugin compiles every tagged literal in your own files, and leaves the packages in `node_modules` alone. Remove the tag from WGSL that null3D does not draw, such as WGSL for another library.

The plugin's WGSL handling is in [wgsl.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/wgsl.ts).

## What the plugin compiles

The plugin compiles these kinds of WGSL. The compile is in [wgsl.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/wgsl.ts), and its build sets are in [material-builds.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/material-builds.ts):

- WGSL without entry points that declares `fn surface`, `fn vertexOffset`, `fn lobe`, `fn coverage` or `fn unlit` is a custom material's WGSL. The plugin builds it into the standard material's shader, once for each of that shader's variants.
- WGSL without entry points that declares `fn effect` or `fn toneCurve` is a [custom effect or tone curve](custom-passes.md#custom-effects). The plugin builds it into every variant of its template.
- WGSL without entry points that declares `fn skyLayer` is a [sky layer](../api/environment.md#sky-layers). The plugin builds it into the engine's sky-layer template.
- WGSL whose `@vertex` entry point takes an `InstanceIn` is a [full shader](#full-shaders) of a custom material. The plugin builds it for WebGPU, and for WebGL2 with and without multi-draw.
- WGSL whose `@vertex` entry point takes the vertex and instance indices and no mesh attribute is a draw shader. A [vertex draw](../api/vertex-draws.md) draws it from a vertex count.
- Other WGSL with entry points is a whole shader. It has one `@vertex` entry point and one or more `@fragment` entry points. Each `@fragment` entry point makes one render pipeline, named after it, with the `@vertex` entry point. A shader with only `@compute` entry points builds for WebGPU alone, because WebGL2 has no compute shaders.

WGSL that is neither stops the build with an error that says how to fix it.

A sketch uses a whole shader only as a compute pass's shader ([Compute passes](custom-passes.md#compute-passes)). WGSL with `@vertex` and `@fragment` entry points draws only as a full shader, with an `InstanceIn` vertex input, or as a draw shader, with the vertex and instance indices. Other render pipelines are for the engine's own passes, and no public call takes them.

The plugin compiles each shader once and caches the result, so a later build compiles only what changed. [Install null3D](../getting-started/install.md#shader-compiles-and-the-cache) says where the cache lives and how to ignore it.

A shader can import the engine's library modules, such as `#import null3d::math`. The plugin resolves each import. [Shader library and imports](../shaders/library.md) lists the modules. It can also import [your project's own modules](#share-functions-between-shaders).

Each shader builds twice. The WebGPU build is WGSL. The WebGL2 build holds one GLSL ES 3.00 program for each render pipeline, and it sets the shader def `WEBGL2`. The WebGL2 build is in [glsl.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/glsl.rs):

```wgsl
#ifdef WEBGL2
    // Code for WebGL2 alone.
#else
    // Code for WebGPU alone.
#endif
```

Both builds follow the [WGSL rules for portable shaders](../shaders/wgsl-rules.md). The rules page says what the build rejects, and what you must test on each path yourself.

You can use arrays in every form that WGSL allows; your WGSL does not change.

<details>
<summary>Technical details: how the WebGL2 build rewrites arrays</summary>

A function can return an array, and an array can take values that are not constants, such as `array<vec3f, 2>(a, b)`. Some Android GPUs reject these forms in GLSL, so the WebGL2 build rewrites them. A function that returns an array gives it through an extra `out` parameter, and an array built from values fills one element at a time. The WebGPU build keeps it as you wrote it.

</details>

### Where the builds go

A custom material, effect or tone curve builds into small files of its own, not your module. The sketch downloads its device's file on first use. The first frame waits for a material's file, and a pass or an effect draws nothing until its file arrives while the rest of the frame draws. Deploy every file that the build writes, or the engine stops with [E1424](../errors/E1424.md).

For example, the [battle comparison's sketch](https://github.com/null3d-engine/null3d/tree/main/examples/compare/battle) has 5 custom materials, and its module takes 5 KB. A device downloads one file of about 20 KB after Brotli compression, and one more for its skinned meshes.

<details>
<summary>Technical details: the build files and their sizes</summary>

A custom material has many builds: one for each variant of the standard material, on each GPU path. The plugin puts them in files of their own, one for each GPU path, each kind of device, and the builds that skin meshes. These are 4 files for WebGPU and 8 for WebGL2, named `material-*.js`. The files of a module hold the builds of all its custom materials, from one `.wgsl` file or from the tagged literals of one script. The text that the builds share is in each file once.

Custom materials build without the half-precision builds that the standard material uses on devices with `shader-f16`. Their color math therefore runs at 32-bit precision.

The material's value in your module holds only its uniforms, its textures, its vertex inputs and a function that imports a file. A device downloads another file only when it needs one: the builds that skin, for the material's first skinned mesh, or the builds without tone mapping, when bloom or depth of field turns on. In `vite build`, the files go into the assets folder with the build's other files. The dev server has no such files: it compiles each build when a page first draws with it. The first frame, and the first frame after `quality.setPreset`, wait for the builds that they need. At any other time, an object stays missing while its build compiles, for example after a light first casts shadows. A production build has its builds ready made, so that wait is shorter.

A custom effect and a custom tone curve build into every variant of their template, on each GPU path. An effect or a curve gets one file for each GPU path, named `effect-*.js` or `curve-*.js`, and its value holds its uniforms, its textures and a function that imports a file.

With every build in it, the battle comparison's module would take 1,504 KB, or 41 KB with Brotli compression. The device's file is 235 to 346 KB, or 18 to 21 KB with Brotli. The thread that draws keeps 3 to 4 MB of shader text. Every build of the device's GPU path would take 7 MB on WebGPU and 27 MB on WebGL2.

</details>

### What a custom material costs on a phone

The shader of a custom material holds the engine's whole lighting code around your function. So each custom material adds shaders of its own, where standard materials with the same features share theirs. On WebGL2, each one adds a program for the lit picture, and more for a depth prepass or for shadows. On WebGPU, a surface function without a `vertexOffset` adds no pipeline for the depth prepass or for occlusion culling. Unless the material is masked, those passes share one depth shader with the engine's own materials.

An iPhone 13 with iOS 18 compiled 6 new programs at a time on WebGL2, with the engine after 0.3.5:

| Program | Time for each |
| --- | --- |
| A custom material's lit program | About 260 to 360 ms |
| A custom material's depth program | About 70 to 100 ms |
| A program of a few lines | About 4 ms |

The length of your WGSL matters little. The same lit programs with twice the text, in functions that nothing called, took no longer. The count of materials matters:

- Use one material for surfaces that differ only in values. Give it a uniform, vertex colors or a value per instance ([Instances](../concepts/instances.md)).
- Put small textures in one atlas or a texture array, so that one material serves them all.
- Leave materials out of the first view when they show later, and warm them up behind the first frame ([A later loading stage](loading-screens.md#a-later-loading-stage)).
- Give the materials of one WGSL the same fixed options, because each mix compiles the shader again ([Fewer shader programs, a faster start](start-time.md#fewer-shader-programs-a-faster-start)).

A test scene with 10 custom materials and several standard ones draws its first frame on that iPhone with 36 programs and 1.9 MB of GLSL. To count your own page's programs, run `bunx @null3d/cli bench start` with `--page '/?gpu=webgl2'` on a build with the plugin's `urlSwitches` option ([bench start](../cli/null3d.md#bench-start)).

## Share functions between shaders

Your shaders can share WGSL functions, structs and constants through modules of your own. A shared module is a `.wgsl` file that starts with `#define_import_path` and an import path of your choice:

```wgsl
// shaders/bump.wgsl
#define_import_path site::bump
#import null3d::noise::{fbm2}

/// Bends a normal with the slope of a noise field.
fn bump_normal(normal: vec3f, uv: vec2f, strength: f32) -> vec3f {
    let step = 0.01;
    let height = fbm2(uv, 4u);
    let slope_u = (fbm2(uv + vec2f(step, 0.0), 4u) - height) / step;
    let slope_v = (fbm2(uv + vec2f(0.0, step), 4u) - height) / step;
    return normalize(normal - strength * vec3f(slope_u, 0.0, slope_v));
}
```

List the file in the plugin's `shaders.modules` option. Paths are relative to Vite's root:

```ts
// vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [null3d({ shaders: { modules: ['shaders/bump.wgsl'] } })],
});
```

Any WGSL that the plugin compiles then imports from the module, as it imports from the engine's library. That covers custom materials, effects, tone curves, sky layers and shaders with entry points, in `.wgsl` files and in tagged literals:

```ts
// sketch.ts
const wall = /* wgsl */ `
#import site::bump::{bump_normal}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.normal = bump_normal(s.normal, input.uv * 8.0, 0.2);
    return s;
}
`;
```

These rules apply to a shared module:

- The `#define_import_path` line comes before the module's imports and code. Only blank lines, comments and WGSL directives, such as `requires`, can come before it, and each directive must. The path has one or more names joined by `::`, and each listed file has a path of its own. Paths that start with `null3d::` are reserved for the engine's library.
- A module can import the engine's modules and your other listed modules. Modules cannot import each other in a circle.
- A module declares functions, structs and constants. It declares no uniforms, storage buffers, textures or samplers. The shader that draws declares those, because the engine sets their bindings for each kind of shader. Read a uniform or sample a texture in that shader, and pass the value to the module's function.
- A module declares no private variables (`var<private>`). Custom effects and tone curves that import one module join into one shader, which holds the module's items once, so they would share the variable. Declare the variable in the shader that uses it, and pass a pointer to it to the module's function. The variable can start from a constant of the module, or have a struct of the module as its type.
- The engine adds WGSL after the WGSL of a custom material, an effect or a tone curve, such as the loader of its uniforms. An `#import` line of such a shader cannot bind the name of an item that the added WGSL declares or uses, such as `custom_value` or `effect_value`. The build stops at the import line, and at the module's line that declares the item. Import the item under another name with `as`, or import the module and call the item by the module's name.
- The names of the parameters of the added WGSL, such as `slot`, `color` or `id`, stay free for imports. A letter in one of its numbers does not, such as the `u` of `0u`, because an import also reads that letter as a name.
- A sky layer and a full shader get no WGSL after their own, so their imports have no such limit.
- A module follows the [WGSL rules for portable shaders](../shaders/wgsl-rules.md). It cannot use `alias`, a name with a double underscore, or a struct field whose name ends in a digit or an underscore.
- A script cannot import a listed module, because the module draws nothing. To read its text, add `?raw` to the path.

An error in a module names the module's own file, line and column, whichever shader imports it. A build compiles a shader again only when its own WGSL or a module that it reaches changed. On the dev server, an edit to a module updates the shaders that reach it, directly or through another module. [Hot reload](#hot-reload) gives the rules.

The modules are read in [wgsl-modules.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/wgsl-modules.ts), and the compiler's rules are in [library.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/library.rs).

## Shader errors

When WGSL does not compile, the plugin stops with the file, line and column of each problem. It shows the code around the first problem, and a fix where the rules give one. For a tagged literal, the place is its line and column in your script file:

```text
null3D could not compile the WGSL:
src/sketch.ts:14:23: expected `;`, found "2.0"
```

- On the dev server, the error shows in Vite's overlay on the page and in the terminal. The engine's start fails too, with [E1410](../errors/E1410.md), because the sketch module did not load.
- An error that only some builds have shows when a page first draws with such a build. An example is WGSL under `#ifdef RECEIVE_SHADOWS`. The message names the builds. The objects that need them do not draw until you fix the WGSL, and then the page reloads.
- In `vite build`, the build checks every variant, or every listed one, and fails with the same message.

The engine raises these errors for a custom material:

| Code | Cause |
| --- | --- |
| [E1215](../errors/E1215.md) | WGSL that the plugin did not compile, or a whole shader passed to `materials.shader`. |
| [E1216](../errors/E1216.md) | A uniform or a texture that the WGSL does not declare, or a value of the wrong kind. |
| [E1217](../errors/E1217.md) | A material option that the call does not take, such as a clear coat on WGSL that names no layers. |
| [E1209](../errors/E1209.md) | A WebGL2 program that reads more textures than one shader stage has units. |
| [E1307](../errors/E1307.md) | The driver could not build a custom material's pipeline, so the objects that draw with it are missing. |
| [E1410](../errors/E1410.md) | The sketch module did not load, which a shader that fails to compile on the dev server causes. |
| [E1424](../errors/E1424.md) | A file that holds the material's builds did not download. |

## Hot reload

On the dev server, the plugin sends a shader that you change to the running page, as [hot.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/hot.ts) does. The page does not reload, so the sketch keeps its state, its camera and its time:

1. You save a `.wgsl` file, a shared module, or a script file whose only change is the WGSL of its tagged literals.
2. The plugin compiles the new WGSL, or each shader that reaches the shared module. It tells each page of the dev server, and the page asks for the builds that it draws with.
3. The engine builds the new shader's pipelines in the background. The old shader draws until they are ready, so no frame loses an object.

On a desktop computer, an edit shows within about a second. Most of that time is the compile of the builds that the page draws with.

These rules apply:

- A change to other code in the script file runs the module again, so Vite reloads the page as it does for any module.
- WGSL that does not compile shows in Vite's overlay and in the terminal. The page keeps drawing with the last shader that compiled. The overlay closes when your fix compiles. For an error that only some builds have, the page reloads too.
- A file that does not compile stops only its own update. After an edit to a shared module, each shader that compiles goes to the page. The overlay shows the error of a shader that does not.
- When a `.wgsl` file or a shared module does not compile as the page loads, the page reloads once your fix compiles.
- A change to the uniforms, the textures or the vertex attributes of a custom material needs a new load of the module. So does a change between a surface function and a full shader, or of the scene inputs that the WGSL reads. A vertex offset that you add or remove needs one too. The materials keep their values in a layout that these set, and a vertex offset gives a material the shaders of its shadows.
- The plugin gives a change that needs a new load to Vite, which reloads the page, as it does for any module. A module of yours that accepts the update with `import.meta.hot.accept` gets the new module in place of the reload.
- A `.wgsl` file is one place, however many modules import it, so an edit of it reaches every material made from it without a reload.
- An edit to [a shared module](#share-functions-between-shaders) counts as an edit of each shader that reaches it. The page reloads when one of those shaders needs a reload, such as an effect.
- Two places whose WGSL compiles to the same shader, such as a `.wgsl` file and a tagged literal with the same text, draw with one shader. The compiled shader decides this, not the text, so texts that differ only in what the compile removes count as the same. An edit of either place reloads the page, so the other place's materials keep their shader.
- A compute pass's shader reloads the page.
- A change to the WGSL of a custom post effect or a custom tone curve reloads the page.

The plugin compiles WGSL on worker threads, so the dev server answers the page's other requests while a shader compiles.

<details>
<summary>Technical details: how the plugin compiles on worker threads</summary>

It starts one thread for each core but one, at most 8, and each takes about 20 MB. In a build of the project, it splits each custom material's variants among the threads. On the dev server, the builds that a page asks for together go to the threads together, one build to a thread. The pool is in [compile-pool.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/compile-pool.ts).

</details>

## TypeScript

The plugin's client types tell TypeScript what a `.wgsl` import gives. Add them to the `types` of your `tsconfig.json`:

```json
{
  "compilerOptions": {
    "types": ["@null3d/vite-plugin/client"]
  }
}
```

### Typed uniforms

TypeScript knows the uniforms of a custom material's WGSL. The `uniforms` option of `materials.shader` and the material's `set()` take only the names that `struct Uniforms` declares. Each name takes a value of the kind that its type takes. A wrong name or a value of the wrong kind fails the type check, before the page runs:

```ts
// sketch.ts
const rings = /* wgsl */ `
struct Uniforms { tint: vec3f, width: f32, offset: vec2f }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let ring = step(1.0 - material.width, fract(input.uv.y * 6.0 + material.offset.y));
    s.baseColor = mix(s.baseColor, material.tint, ring);
    return s;
}
`;

// In the setup:
const banded = materials.shader({ wgsl: rings, uniforms: { tint: '#ff6a00', width: 0.5 } });
banded.set({ width: 0.3, roughness: 0.4 });
banded.set({ widht: 0.3 }); // Type error: widht is not a uniform. Did you mean width?
banded.set({ offset: [0, 1, 2] }); // Type error: a vec2f takes two numbers.
```

The declarations are written in [declarations.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/declarations.ts), from the uniform packing in [uniforms.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/uniforms.rs).

`set()` takes the standard values too, such as `color` and `roughness`. So a material's uniform cannot have the name of a standard value, and `materials.shader` throws [E1216](../errors/E1216.md) for one. Name a color uniform `tint` or `glow`, never `color`.

`set()` refuses the values of the standard material's maps, such as `normalScale`, and its anisotropy, because a custom material has neither. The names `anisotropy`, `bumpScale`, `displacementScale` and `displacementBias` stay reserved.

| Uniform type | Value in TypeScript |
| --- | --- |
| `f32` | A number |
| `i32`, `u32` | A whole number |
| `vec2f` | Two numbers, `[x, y]` |
| `vec3f` | Three numbers, or a color as `color` takes it |
| `vec4f` | Four numbers |

TypeScript finds the uniforms in each form of WGSL in its own way:

- For a template literal tagged `/* wgsl */`, TypeScript reads `struct Uniforms` from the literal's text. Keep the literal in a `const`, or write it in the call. A variable of type `string` hides the text, and then any name passes the type check.
- For a `.wgsl` file, the plugin writes a declaration beside the file each time it compiles it, such as `glow.wgsl.d.ts` beside `glow.wgsl`. Commit the declarations with your WGSL, so that a type check without Vite sees them. Until the plugin writes a file's declaration, its import takes any name. The `wgslDeclarations: false` option of the plugin turns the declarations off, for a project without TypeScript.

The `textures` option takes the names of the WGSL's texture declarations in the same way. A name that the WGSL does not declare fails the type check.

The engine also checks each name and value when the call runs, so JavaScript gets the same checks. It throws [E1216](../errors/E1216.md) for a name that is not a uniform or a texture of the WGSL, and for a value of the wrong kind. A float uniform's numbers run from about -3.4e38 to 3.4e38, the range that stays finite as a 32-bit float.

A list of values for several materials needs a type. In a plain array, TypeScript makes `[0, 1]` a list of any length. `UniformValues<typeof rings>` types the `uniforms` option, and `ShaderValues<typeof rings>` types what `set()` takes:

```ts
import type { ShaderValues, UniformValues } from '@null3d/engine';

const looks: UniformValues<typeof rings>[] = [
  { tint: '#ff6a00', offset: [0, 0.5] },
  { tint: '#4080ff', width: 0.8 },
];
const changes: ShaderValues<typeof rings>[] = [{ width: 0.2, roughness: 0.3 }];
```

## Related pages

- [Surface functions](../shaders/surface-functions.md): custom materials that keep the engine's lighting.
- [WGSL rules for portable shaders](../shaders/wgsl-rules.md): what the build rejects, and what it cannot check.
- [Shader library and imports](../shaders/library.md): the engine's modules that a shader can import.
- [Install null3D](../getting-started/install.md): the Vite plugin and its other jobs.
