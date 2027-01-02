---
id: getting-started/third-party-notices
title: Third-party notices
summary: "The third-party code in each null3D package, with its version and license, and the notices file that a build writes beside the page."
---

# Third-party notices

Some null3D packages ship code from other projects, as the original file or as a port of it. Each license asks a copy to carry its notice, so every such package ships a `THIRD-PARTY-NOTICES.txt` file with the full text; the engine's copy is [here](https://github.com/null3d-engine/null3d/blob/main/packages/engine/THIRD-PARTY-NOTICES.txt). A production build with the Vite plugin collects these notices into `null3d-third-party-notices.txt` beside the page ([index.ts](https://github.com/null3d-engine/null3d/blob/main/packages/vite-plugin/src/index.ts)). Keep that file with the build when you publish it, or show its text in your game's credits ([Hosting](hosting.md#publish-the-third-party-notices)).

## Each package

| Package | Third-party code | License | Where | Notices |
| --- | --- | --- | --- | --- |
| `@null3d/engine` | 13 projects, among them Basis Universal, Draco, meshoptimizer and three.js. See [The engine](#the-engine). | Apache License 2.0, BSD 3-Clause and MIT | `vendor/`, the shader modules, `panorama-worker.js`, `dist/wasm` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/baked-light` | None, its own code | None | `payload.js`, `stats.js`, `half-float.js` and `placement.js` | None |
| `@null3d/cli` | Basis Universal, ufbx, three.js and the asset module's crates. See [The tools](#the-tools). | Apache License 2.0, BSD 3-Clause and MIT | `vendor/`, `dist/assets.wasm` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/vite-plugin` | naga, naga_oil and the shader compiler's crates, and the engine shaders it embeds. See [The tools](#the-tools). | MIT, Apache License 2.0, BSD 3-Clause and Zlib | `dist/shader-compiler.wasm` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/controls` | three.js 0.186.1, the math and the option names of its controls | MIT | `lib/index.js` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/geometry` | three.js 0.186.1, its generators, curves, paths and shapes; earcut 3.0.2 | MIT and ISC | `lib/index.js` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/three-compat` | three.js 0.186.1, its tone curves and its outline pass | MIT | `lib/index.js` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/cloth` | The Rust standard library in its solver, beside its own code | MIT | `dist/cloth.wasm` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/grass` | None, its own code | None | `lib/index.js` | None |
| `@null3d/impostors` | None, its own code | None | `lib/index.js` | None |
| `@null3d/particles` | The Rust standard library in its modules, beside its own code | MIT | `dist/particles.wasm`, `dist/leaves.wasm` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/sound` | The Rust core library and libm 0.2.16 in its mixer, beside its own code | MIT | `dist/sound.wasm` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/splats` | The Rust core library and libm 0.2.16 in its selection, beside its own code, which reads Niantic's published SPZ format | MIT | `dist/splats.wasm` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/terrain` | The Rust core library and libm 0.2.16 in its builder, beside its own code | MIT | `dist/terrain.wasm` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/water` | The Rust standard library in its module, beside its own code | MIT | `dist/water.wasm` | `THIRD-PARTY-NOTICES.txt` |
| `@null3d/wind` | The Rust standard library in its module, beside its own code | MIT | `dist/wind.wasm` | `THIRD-PARTY-NOTICES.txt` |

The null3D packages themselves are offered under the MIT License or the Apache License 2.0. A production build writes the notices of every package that a page ships into `null3d-third-party-notices.txt`.

## The engine

`@null3d/engine` ships these parts:

| Part | License | Where |
| --- | --- | --- |
| Basis Universal 2.50, the KTX2 transcoder | Apache License 2.0 | `vendor/basis` |
| Zstandard, inside the transcoder | BSD 3-Clause | `vendor/basis` |
| meshoptimizer 1.3.0, the meshopt decoder | MIT | `vendor/meshopt` |
| Draco 1.5.7, the glTF decoder | Apache License 2.0 | `vendor/draco` |
| three.js 0.186.1: the specular table, the math, the tone curves, the ambient occlusion and wide line shaders, and the HDR and EXR readers | MIT | the core, the shader library, `panorama-worker.js` |
| Filament: the specular anti-aliasing kernel, the anisotropic highlight, and AgX's punchy look | Apache License 2.0 | the shader library |
| KinoBokeh and Unity's post-processing stack v1: the depth-of-field gather, its setup and the composite | MIT | the shader library |
| AMD FidelityFX: FSR 1's RCAS sharpening and SSSR's ray march | MIT | the shader library |
| Qualcomm Snapdragon GSR 1: the render-scale upscale | BSD 3-Clause | the shader library |
| TinyEXR and OpenEXR, whose code the EXR decoders follow | BSD 3-Clause | `panorama-worker.js` |
| Linearly transformed cosines, the area light tables | BSD 3-Clause | `vendor/ltc` |
| SMAA 1x, the anti-aliasing of the optional [moment transparency layer](../api/materials.md#moment-transparency) | MIT | the renderer's moment layer tables and shaders |
| The Rust crates of the core: the standard library, wasm-bindgen, cfg-if, once_cell and dlmalloc | MIT or Apache License 2.0 | `dist/wasm` |

The full texts are in the engine's [`THIRD-PARTY-NOTICES.txt`](https://github.com/null3d-engine/null3d/blob/main/packages/engine/THIRD-PARTY-NOTICES.txt).

## The tools

The command-line tool and the Vite plugin put no code in a page. Their packages still ship WebAssembly modules. The Vite plugin's module also holds the text of every engine shader, so the projects whose code those shaders port are named there too.

`@null3d/cli` ships these parts:

| Part | License |
| --- | --- |
| Basis Universal 2.50, the KTX2 encoder | Apache License 2.0 |
| Zstandard, inside the encoder | BSD 3-Clause |
| ufbx 0.23.1, the FBX and OBJ reader | MIT |
| The crates that read OpenEXR files, `exr` 1.74.2 and `lebe` 0.5.3 | BSD 3-Clause |
| three.js 0.186.1: the environment maps and the built-in room | MIT |
| The other crates of the asset module, such as `half`, `miniz_oxide` and `zune-inflate` | MIT or Apache License 2.0 |

`@null3d/vite-plugin` ships these parts:

| Part | License |
| --- | --- |
| naga and naga-types 30.0.1, and naga_oil 0.23.0, the WGSL parser, validator and translator | MIT or Apache License 2.0 |
| serde 1.0.229, serde_json 1.0.151 and toml 1.1.6, the module's JSON and TOML interfaces | MIT or Apache License 2.0 |
| The other crates of the shader compiler, such as indexmap, hashbrown, regex and codespan-reporting | MIT, Apache License 2.0 or Zlib, as each crate states |
| The engine shaders in the module: three.js's ports, Filament's kernel and punchy look | MIT and Apache License 2.0 |
| The engine shaders in the module: KinoBokeh and Unity's post-processing stack v1 | MIT |
| The engine shaders in the module: AMD FidelityFX FSR 1's RCAS and SSSR's ray march | MIT |
| The engine shaders in the module: Qualcomm Snapdragon GSR 1 | BSD 3-Clause |
| The engine shaders in the module: SMAA 1x's three steps | MIT |

## The example add-ons

[`examples/addons/`](https://github.com/null3d-engine/null3d/tree/main/examples/addons) holds aurora, car-paint, facades, ground-marks, lens-kit, screens, traffic-lanes and weather. No package publishes them. Each builds on the engine's public API and implements its techniques in its own code, so it carries the engine's license and no third-party notice.

## The demos' night sky

The demos' night sky reads [`examples/lib/stars.bin`](https://github.com/null3d-engine/null3d/blob/main/examples/lib/stars.bin), a list of 4,921 stars with their places, brightness and spectral types from [Wikidata](https://www.wikidata.org/wiki/Wikidata:Licensing). Wikidata's data is in the public domain (CC0 1.0), so the list carries no notice. No package holds it.

The Milky Way in that sky is [`examples/lib/milky-way.jpg`](https://github.com/null3d-engine/null3d/blob/main/examples/lib/milky-way.jpg). It is made from [Deep Star Maps](https://svs.gsfc.nasa.gov/3895), which plots just over 100 million stars from the Bright Star, Tycho-2 and UCAC3 star catalogs. The picture keeps only the glow between those stars. No package holds it.

- Credit: NASA/Goddard Space Flight Center Scientific Visualization Studio.
- Visualizers: Ernie Wright (USRA) and Tom Bridgman (Global Science and Technology, Inc.).

## Where the notices are

Each package's `THIRD-PARTY-NOTICES.txt` holds the full text. The engine's copy is also at `node_modules/@null3d/engine/THIRD-PARTY-NOTICES.txt` after an install.

The tools' notices stay out of the build's notices file, because a page ships none of their code.

## Related pages

- [Hosting](hosting.md#publish-the-third-party-notices): publishing the notices file with the build.
- [Engine API](../api/engine.md): the engine package that ships the notices.
