# Vite plugin for null3D

`@null3d/vite-plugin` sets up Vite for a [null3D](https://github.com/null3d-engine/null3d) project.
It sends the headers that worker threads need, compiles your WGSL for WebGPU and WebGL2, and
builds production files that ship the engine core. Every Vite build of a null3D project needs it.

## Install

```sh
bun add @null3d/engine
bun add -d vite @null3d/vite-plugin
```

The plugin needs Vite 8 or newer.

## Use

```ts
// vite.config.ts
import null3d from '@null3d/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [null3d()],
});
```

Run `bunx vite` for the dev server and `bunx vite build` for the production files. For the types
of `.wgsl` and `?optimized` imports, add `@null3d/vite-plugin/client` to the `types` in your
`tsconfig.json`.

## What it does

- It sends the two cross-origin isolation headers on every response from `vite` and
  `vite preview`, the `.wasm` files and worker scripts included. Worker threads need them to share
  memory.
- It compiles the WGSL in `.wgsl` files and in template literals tagged `/* wgsl */`, for WebGPU
  and WebGL2. A shader error stops Vite with its file, line and column. On the dev server, a
  shader that you change reaches the running page without a reload.
- Each compiled shader stays in `node_modules/.cache/null3d-shaders`, so a later build compiles
  only what changed.
- An import such as `import shipUrl from './ship.glb?optimized'` runs the asset tool of
  `@null3d/cli` on the glTF model. The import gives the optimized model's address for
  `assets.loadGltf`. Add the tool with `bun add -d @null3d/cli`.
- A production build compiles the sketch file for its worker, ships the engine's WebAssembly
  core and drops the engine's development checks. It copies the engine's compiled shader files
  beside the page: all of them, or only the builds that the `shaders.list` option names. It
  writes the builds of your custom materials, effects and tone curves beside the page too, in
  files that the bundler never reads.
- Each built page that loads the engine gets a small script that starts the core's download at
  once. The build also writes the third-party notices and a list of its files,
  `null3d-files.json`. The list serves offline play. Its `head` field names the files for the head
  of a page that Vite does not build, such as a page of Gatsby, Next.js or a CMS.

## Options

```ts
null3d({ https: true, certDir: 'certs', assets: { lod: true, maxTextureSize: 1024 } });
null3d({ shaders: { list: 'shader-permutations.txt', modules: ['shaders/bump.wgsl'] } });
null3d({ pipelineList: 'pipeline-lists.json' });
```

- `https` serves HTTPS on your local network, from both `vite` and `vite preview`. A phone or
  tablet needs it for shared memory and WebGPU. The plugin reads `cert.pem` and `key.pem` from
  `certDir`, which is `target/dev-cert` in the project unless you set it.
- `http2` serves the `https` server over HTTP/2, which sends all of the page's requests at once on
  one connection. A dev page asks for hundreds of modules. It is off by default, because Safari on
  an iPad sometimes stops while a worker loads its modules over HTTP/2.
- `wgslDeclarations` writes a TypeScript declaration beside each `.wgsl` file, with the types of
  its uniforms. It is on by default. Set it to false in a project without TypeScript.
- `assets` takes the asset tool's options for `?optimized` models, such as `lod`, `simplify` and
  `maxTextureSize`.
- `shaders.list` names a list of the shader permutation words that the project's pages draw with,
  relative to Vite's root. `bunx @null3d/cli shaders record` writes it. A production build then
  copies only the builds of the listed words, and fails when no shader build of the project holds
  a listed word. It compiles the project's custom materials, effects and tone curves for those words
  alone. Of those that an add-on package ships compiled, it ships the builds of those words alone.
  Without it, a build copies the whole set, thousands of files and gigabytes, and warns with the
  size that it copied.
- `shaders.gpuPaths` names the GPU paths whose shaders a build ships, such as `['webgpu']` for an
  app whose browser always offers WebGPU. A build then copies no WebGL2 shader files, and compiles
  your own shaders for WebGPU alone. A page on a device that would need WebGL2 fails with E1308,
  and the value must include `webgpu` (the default is both paths). The dev server keeps both paths
  and warns when a page draws the one that a build drops, and the option combines with
  `shaders.list`.
- `shaders.modules` names the files of WGSL that your own shaders share, relative to Vite's root.
  Each file starts with `#define_import_path` and a path of your choice, such as `site::bump`. Your
  custom materials, effects, tone curves, sky layers and whole shaders then import from it with
  `#import site::bump::{bump_normal}`. A listed file may import the engine's modules and other
  listed files. The dev server updates each shader that reaches a file that you edit.
- `pipelineList` names a file of the pipelines that the first frame of each page builds, relative to
  Vite's root. `bunx @null3d/cli shaders record --pipelines pipeline-lists.json` writes it in the
  same run as the shader list. The build ships the file with the page only when it is there, and a
  start with no stored list builds its own sketch's pipelines ahead of their commands. Every page of
  the build downloads the whole file, so list the sketches that build many pipelines. A stale, broken
  or missing list never stops a scene.
- `urlSwitches` lets the page's address set the engine's test switches, such as `?gpu=`, in a
  production build too. Leave it out for a shipped game. Development builds then read the
  switches and production builds do not, so a link cannot change how the game runs. Such a
  production build warns in the console when the address holds switches, a game's own setting
  with a switch's name included. An explicit `false` turns them off in every build, the dev
  server's and the `null3d` command's included, without the warning.

## Costs and limits

- The first build compiles every shader in the project, and one compile can take most of a
  second. The plugin prints the file that it compiles, so the pause does not look like a hang.
- null3D supports and tests Vite with this plugin, and no other bundler.

## Docs

- [Install null3D](https://github.com/null3d-engine/null3d/blob/generated/docs/getting-started/install.md):
  each job of the plugin, and the shader cache.
- [Hosting](https://github.com/null3d-engine/null3d/blob/generated/docs/getting-started/hosting.md):
  the headers, and a certificate for HTTPS on a phone.
- [Add null3D to an existing website](https://github.com/null3d-engine/null3d/blob/generated/docs/guides/existing-websites.md):
  the build for a site that makes its own pages, and the tags for a page's head.
- [Custom shaders](https://github.com/null3d-engine/null3d/blob/generated/docs/guides/custom-shaders.md)
  and [the asset pipeline](https://github.com/null3d-engine/null3d/blob/generated/docs/guides/assets-pipeline.md).
- [Ship only the shaders you draw with](https://github.com/null3d-engine/null3d/blob/generated/docs/guides/shader-builds.md):
  the shader list and the GPU paths that a production build ships.

## License

Licensed under either of the Apache License 2.0 or the MIT license, at your option.
