---
id: shaders/wgsl-rules
title: WGSL rules for portable shaders
summary: "The three shared language features; optional features; flat interpolation; warnings for atomic compare-exchange and for too many values between the stages; limits budget; rules the build cannot check."
---

# WGSL rules for portable shaders

The engine draws WGSL of your own in [custom materials](surface-functions.md), [custom effects and tone curves](../api/post.md#custom-effects) and [sky layers](../api/environment.md#sky-layers). It draws it too in the draw shaders of [vertex draws](../api/vertex-draws.md), the [full-screen passes](../api/render.md#full-screen-passes) and [compute passes](../api/render.md#compute-passes) of `render.addPass`, and an add-on's [feature effects](../api/feature-effects.md). Every one follows the rules on this page.

One WGSL shader runs on every null3D path: WebGPU, WebGPU's compatibility mode and WebGL2. For WebGL2, null3D's shader build translates it to GLSL ES 3.00. A shader can therefore use only what every path and every target browser supports. The translation is in [glsl.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/glsl.rs).

The build checks the engine's own shaders against most rules on this page. It checks the WGSL that [the Vite plugin compiles](../guides/custom-shaders.md) from your code too. When a shader breaks one of these rules, the build fails and gives the file, line and column, with a fix. [Rules the build cannot check](#rules-the-build-cannot-check) lists the others, so test those on each path.

<details>
<summary>Technical details: how the build checks and translates WGSL</summary>

The build compiles WGSL with naga 30, and joins a shader's `#import` modules with naga_oil. naga's GLSL writer makes the WebGL2 build. [features.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/features.rs) holds the rules that the build checks, and [glsl.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/glsl.rs) holds the translation.

</details>

## Language features

WGSL language features are additions to the language, such as assignment to part of a vector. Each browser reports the features it supports, and the lists differ. null3D shaders may use only the three features that Chrome, Safari and Firefox all report:

- `packed_4x8_integer_dot_product`
- `pointer_composite_access`
- `readonly_and_readwrite_storage_textures`

A shader can use a feature without a `requires` directive, so the build looks for the code that each other feature allows. It rejects this code:

| Feature | What the build rejects | What to write instead |
| --- | --- | --- |
| `swizzle_assignment` | An assignment to a swizzle, such as `color.rgb *= 2.0;` | Assign each component on its own, or assign the whole vector |
| `texture_and_sampler_let` | A `let` that holds a texture or a sampler | Use the texture or sampler variable directly |
| `unrestricted_pointer_parameters` | A pointer parameter into the `storage`, `uniform` or `workgroup` address space, and a pointer to part of a variable as an argument | Pass a pointer to a whole `function` or `private` variable, or use the global variable directly |
| `uniform_buffer_standard_layout` | A uniform buffer that breaks the uniform layout rules, such as one that holds an `array<f32, 4>` | Give arrays a 16-byte stride, such as `array<vec4f, 4>`, and align nested structs to 16 bytes |
| `immediate_address_space` | `var<immediate>` | A uniform buffer |
| `linear_indexing` | `@builtin(global_invocation_index)` and `@builtin(workgroup_index)` | Compute the index from `global_invocation_id` or `workgroup_id` and the workgroup size |
| `subgroup_id` | `@builtin(subgroup_id)` and `@builtin(num_subgroups)` | Code that does not need subgroups, which are optional in WebGPU |
| `fragment_depth` | A depth mode in `@builtin(frag_depth, ...)` | `@builtin(frag_depth)` without a depth mode |
| `buffer_view` | The `buffer` type, and `bufferView`, `bufferArrayView` and `bufferLength` | Declare each variable with the type it holds |
| `texture_formats_tier1` | A storage texture in a newer texel format, such as `r8unorm` or `rg16float` | A core storage texel format, such as `rgba8unorm`, `rgba16float`, `r32float` or `rgba32float` |
| `atomic_vec2u_min_max` | `atomicStoreMin` and `atomicStoreMax` | 32-bit atomics, such as `atomicMin` on `atomic<u32>` |

A `requires` directive that names any feature outside the three also fails the build.

## Optional features

The build allows only what every WebGPU device supports. Each WGSL extension needs an optional WebGPU feature that some devices lack. The build therefore rejects an `enable` directive for any extension, such as `f16`, `subgroups`, `clip_distances`, `dual_source_blending` or `primitive_index`.

16-bit floats need the optional feature `shader-f16`. The build therefore rejects the `f16` type, the vector and matrix types that end in `h`, such as `vec3h`, and values such as `1.0h`. Write the math in `f32` types and values, such as `vec3f` and `1.0`.

## Code that WebGL2 cannot run

For WebGL2, the build rejects code that GLSL ES 3.00 cannot express, such as a storage buffer. The message names the pipeline and the shader stage.

The build also rejects a copy of an array out of a uniform buffer. Such a copy is an array, or a struct that holds one, read whole into a `let` or passed to a function. Some phone GPUs leave such a copy's arrays empty on WebGL2. Read one element at a time, such as `params.weights[i]`, or hold the vectors in named fields. The message names the function.

Some phone GPUs store each value in a GLSL struct at half precision on WebGL2. The build works around this for most structs. An array of structs stays whole, so keep the values in such an array within half precision's range, from about 6.1e-5 to 65504. When the build cannot work around a struct, it fails and names the function.

<details>
<summary>Technical details: how the build splits structs for WebGL2</summary>

For WebGL2, the build splits each struct value into its members. This covers struct parameters, results and variables, and `private` struct variables with their initial values. A function can take a pointer to a whole struct variable in the `function` or `private` address space: the build then passes a pointer to each member. The build splits the results of `modf` and `frexp` too.

</details>

The build rejects a GLSL name that starts with `gl_` and is not one of GLSL's own, because GLSL ES reserves such names. So do not give anything a name that starts with `gl_`, and do not name anything `gl`: when two names `gl` meet in one shader, the build names the second one `gl_1`. The message names the pipeline and the shader stage.

## Flat interpolation

Write flat interpolation as `@interpolate(flat, either)`, so that any vertex of a triangle can give the value. `@interpolate(flat)` means `flat, first`: the first vertex of each triangle gives the value. WebGL2 and WebGPU's compatibility mode cannot provide that, so the build rejects `@interpolate(flat)` and `@interpolate(flat, first)`.

## Atomic compare-exchange

The build warns when a shader calls `atomicCompareExchangeWeak`, as [features.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/src/features.rs) holds the check. Safari 27.0 cannot compile such a shader, on atomics in any address space. The shader fails to load on every Apple device with that version. Later Safari 27 releases can fail the same way until they include WebKit's fix, so test such a shader on each Safari version you support.

The build warning names the WebKit fix. Other browsers run it. The shader still builds, so you choose whether to keep the call. The engine's own shaders never call it.

To claim a slot, store your value into a free slot with `atomicStore`. Then call `workgroupBarrier()`, and read which value the slot holds with `atomicLoad`. `atomicExchange`, `atomicMin` and `atomicMax` also compile on every target browser.

## Values between the stages

A shader passes at most 14 values from its vertex stage to its fragment stage. The build warns when a shader needs more, with the shader's file, the entry point and the number of places.

Some Android phones offer 14 places: those with a small PowerVR GPU, such as the Moto G54 5G and the Moto G73 5G. WebGPU's default is 16. Their Vulkan driver gives [64 components](https://vulkan.gpuinfo.org/displayreport.php?id=46943) between the stages, and a place holds four. [Dawn](https://dawn.googlesource.com/dawn/+/refs/heads/main/src/dawn/native/vulkan/PhysicalDeviceVk.cpp), which draws for Chrome and for native apps, keeps two places for the position and the pixel's center: 64 / 4 - 2 = 14.

In a native app such a phone reports WebGPU's default all the same, so the phone itself gives no error. The shader could draw wrong or fail there. So a native app's build stops with an error that names the shader, the count and the limit of 14. It stops for a shader in an installed package too, when the package was packed with a null3D release that writes the count into it. An older package gives no error. A web build gives the same text as a warning, because a web page may be made for computers only.

The build counts as WebGPU does:

- Each `@location` takes one place, whatever its type.
- Each number below the highest `@location` takes a place too, used or not.
- In the fragment stage, `front_facing`, `sample_index`, `sample_mask`, `primitive_index`, `subgroup_invocation_id` and `subgroup_size` take one place each. They share the places with the locations, and a gap in the numbers gives them no room of its own.

To pass fewer values, number the locations from 0 without gaps, and pack small values into one `vec4f`. The engine's own shaders never need more than 14 places.

## Directives

WGSL directives, such as `requires` and `diagnostic`, go on the first lines of a file, above every `#import` line. The build reads directives only from the top of a file, so it rejects a directive below other code.

## Rules the build cannot check

The build does not check these rules, so test your shaders on each path. [Choosing a tier for testing](../concepts/backends.md#choosing-a-tier-for-testing) shows how to force each one.

### Limits

A shader stays within WebGPU's default limits, and within the lower limits of compatibility mode. [The portable budget](../concepts/backends.md#the-portable-budget) gives the engine's limits for bind groups, buffers and textures. The budget for shaders is:

| Limit | Budget |
| --- | --- |
| Vertex attributes | 16, with `vertex_index` and `instance_index` counted |
| Values that the vertex stage passes to the fragment stage | 14, as [Values between the stages](#values-between-the-stages) counts them |
| Sampled textures in a stage | 16 |
| Samplers in a stage | 16 |
| Uniform buffers in a stage | 12 |
| Storage buffers in a stage | 8, but 4 in the fragment stage and none in the vertex stage |
| Storage textures in a stage | 4, and none in the vertex stage |
| Compute workgroup size | 128 invocations in all: at most 128 in x and in y, and 64 in z |
| Workgroup memory | 16 KB |

### 32-bit float textures

Read 32-bit float textures, such as `r32float` and `rgba32float`, without filtering: use `textureLoad`. A filtering sampler on such a texture needs the optional WebGPU feature `float32-filterable`, and some devices lack it, such as iPads. For float data that you filter, use a 16-bit float texture. A WGSL texture type does not say how many bits each texel has, so the build cannot check this rule.

### Sampling in branches

`textureSample` chooses a mip level from the texture coordinates of neighboring pixels. It must therefore run where every pixel of a triangle takes the same path. The same holds for `textureSampleBias`, `textureSampleCompare`, and derivatives such as `dpdx` and `fwidth`.

In a branch that depends on a value that differs between pixels, sample before the branch, or use `textureSampleLevel` with a mip level. Chrome rejects a shader that breaks this rule when the engine creates it on WebGPU. On WebGL2, the sample gives an undefined value there. The shader translator that the build uses does not check this rule.

```wgsl
// Chrome rejects this: the branch depends on the pixel's position.
if in.uv.x > 0.5 {
    color = textureSample(pattern, patternSampler, in.uv);
}

// This runs everywhere.
let sampled = textureSample(pattern, patternSampler, in.uv);
if in.uv.x > 0.5 {
    color = sampled;
}
```

### The remainder operator

WGSL's `%` on floats keeps the sign of the left value, as in C: `-1.5 % 1.0` is `-0.5`. GLSL's `mod` gives `0.5` there. When you port GLSL, write `mod(x, y)` as `x - y * floor(x / y)`. The build keeps WGSL's meaning in the GLSL that it writes for WebGL2.

On integers, give `%` values of zero or more, or use `u32`. GLSL ES 3.00 leaves the result undefined when a value is negative, so WebGL2 can give another result than WebGPU.

### The order of limits

Keep the low limit of `clamp` at or below the high one. WGSL leaves a float `clamp` with crossed limits open: a GPU may give the high limit, or the middle of the three values. Apple and Pixel 9 GPUs give the high limit. The Samsung Galaxy S24 gives the middle value.

Such a shader can look right on your machine and wrong on a phone. Limits that you compute can cross at some pixels only. Where they can, write the order that you want:

```wgsl
// Near the camera the shortest step is longer than the longest one, and GPUs differ.
let stride = clamp(wanted, shortest, longest);

// The longest step wins on every GPU.
let stride = min(max(wanted, shortest), longest);
```

Give `smoothstep` a low edge below its high edge. Equal edges divide by zero, so keep a small gap where a setting can be 0, such as `smoothstep(0.0, max(softness, 1e-4), gap)`. Write a falling ramp as `1.0 - smoothstep(low, high, x)`. WGSL allows the edges in falling order, but GLSL leaves the result open, so WebGL2 can give another one.

## Related pages

- [GPU tiers and backends](../concepts/backends.md): the three paths and the capability flags.
- [Shader library and imports](library.md): the engine's modules that a shader can import.
- [Custom shaders](../guides/custom-shaders.md): WGSL in sketch code, and how the build reports its errors.
