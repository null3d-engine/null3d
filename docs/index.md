---
id: index
title: null3D
summary: "What null3D is and how the docs are organized."
---

# null3D

null3D is a high-performance 3D engine for AAA-quality graphics in the browser. Its tests have run on Macs and on more than 20 models of phone and tablet. They cover six browsers: Chrome, Safari, Firefox, Edge, Brave and Samsung Internet. null3D aims at four things: AAA-quality graphics, wide device compatibility, speed and coding with agents.

![A hilly Mediterranean island with forests, a beach and a harbour town, drawn by null3D with WebGPU.](images/index/showcase-island.webp)

The [Island showcase](https://github.com/null3d-engine/null3d/tree/main/examples/showcase/island).

- **AAA-quality graphics.** [Physically based materials](api/materials.md) take [layers](api/material-layers.md) such as clear coat and sheen. The sun and lamps cast [shadows](concepts/shadows.md). The [sky](api/environment.md) has layered clouds and fog, and probes give reflections and indirect light. [Post effects](api/post.md) add depth of field, bloom and color grading.
- **Wide device compatibility.** One sketch runs on computers, tablets and phones. The engine draws with WebGPU, and with WebGL2 where WebGPU is missing, from the same code. [GPU tiers and backends](concepts/backends.md) lists the browsers, and [Quality presets](concepts/quality-presets.md) says how the engine fits its work to each device.
- **Performance.** null3D is built for fast frames, a quick start and low memory use. Its Rust core works through the scene in flat arrays, and optional code loads only when a sketch needs it. In the S2 benchmark, a scene graph of 5,096 objects, null3D takes 0.35 ms of CPU time per frame and three.js takes 3.18 ms. Both figures come from Chrome on a MacBook Pro. [What gets faster](porting/threejs-overview.md#what-gets-faster) lists every benchmark scene, and the [performance guide](guides/performance.md) shows how to keep your own scene fast.
- **Coding with agents.** Two agent skills come with the engine, and each new project comes with rules for its agent. Every error has a code and a page that says how to fix it. The command line tool connects an agent to the running scene, so it can see and check its own work ([Working with AI agents](guides/agents.md)).

Its core is Rust compiled to WebAssembly. It runs on worker threads when the page sends the two headers that make it cross-origin isolated ([Hosting and cross-origin isolation](getting-started/hosting.md)). The page's main thread then stays free.

In null3D, a 3D scene is called a **sketch**. A sketch is a TypeScript module that builds its scene with `defineSketch` and updates it every frame. It runs in a worker of its own, while the page keeps the HTML.

## How the pages work

The [glossary](getting-started/glossary.md) gives the meaning of each word that the docs use for the engine's parts, such as sketch, scene, handle and instance batch.

Each page names the limits of its feature, with a workaround where one exists. Coding agents use only the APIs that these pages and the engine's type declarations show. The null3D agent skills follow the same rule.

Each `api/` page links to its API reference, which the engine's doc comments generate, so it always matches the code.

## Where to start

- New to null3D: [Install null3D](getting-started/install.md), then [Your first scene](getting-started/first-scene.md). To use one HTML file with no bundler, after a build from source, see [A page with no bundler: the CDN build](getting-started/cdn.md). To start from a template, [Project structure](getting-started/project-structure.md).
- Porting from three.js: [Porting from three.js](porting/threejs-overview.md), with the [three.js to null3D mapping](porting/threejs-mapping.md) as the lookup table.
- Working with a coding agent: [Working with AI agents](guides/agents.md).
- Shipping: [Hosting and cross-origin isolation](getting-started/hosting.md) and [Deploying](guides/deploying.md). To add a scene to a website that has its own build, see [Add null3D to an existing website](guides/existing-websites.md).
- Before you publish a game: [Choose the devices that your game supports](guides/choose-devices.md).
- A scene that looks like the best current games: [The AAA look](guides/aaa-look.md) lists every technique and its setting.
- A slow scene: the [performance guide](guides/performance.md), [Phones and tablets](guides/phones.md) and [Quality presets](concepts/quality-presets.md).
- Common tasks: the [Cookbook](cookbook/index.md).
- Writing an add-on: [Building an add-on](guides/add-ons.md), then [Add-on feature descriptions](api/features.md).
- How it works: [Architecture: threads and the frame](concepts/architecture.md) and [GPU tiers and backends](concepts/backends.md).

Coding agents can look pages up by ID. A page's ID is its path under `docs/` without `.md`, such as `concepts/architecture`. The same pages ship inside the `@null3d/engine` package, so they always match the installed engine.

## All pages

[All pages](pages.md) lists the pages of each area and group. [Error codes](errors/index.md) lists every error code.
