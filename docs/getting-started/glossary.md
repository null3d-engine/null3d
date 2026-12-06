---
id: getting-started/glossary
title: Glossary
summary: "The words the docs use for the engine's parts, from sketch and page to handle, mesh and add-on."
---

# Glossary

The docs use these words in a fixed sense. Each row gives the meaning and links the page that explains the idea in full.

| Word | Meaning |
| --- | --- |
| Add-on | A package that adds a feature to the engine, such as grass, water or sound. See [Building an add-on](../guides/add-ons.md). |
| Asset | A file that the engine loads and turns into scene data, such as a model, an image or an environment map. See [Assets and prefabs](../concepts/assets.md). |
| Context | The object that `setup` receives, which holds the calls that make the scene, such as `scene`, `materials` and `geometry`. See [Sketch API](../api/sketch.md). |
| Culling | The test that skips objects that a camera cannot see, so the frame does less work. See [Culling](../concepts/culling.md). |
| Draw list | The binary record of a frame's passes and draws. The sketch worker records it, and the render worker replays it. See [Architecture](../concepts/architecture.md). |
| Dynamic | An object that the engine recomputes in every frame, because it moves in most frames. See [Static and dynamic objects](../concepts/static-dynamic.md). |
| Engine | The object that `createEngine` returns, which owns the workers, the canvas and the scene. See [Engine](../api/engine.md). |
| Frame | One drawn image, with its work split between the sketch and the GPU. See [Architecture](../concepts/architecture.md). |
| Geometry | The mesh calls, such as `geometry.box`, and the meshes that they make. See [Geometry](../api/geometry.md). |
| GPU path | The interface that the engine draws with: WebGPU, or WebGL2 where WebGPU is missing. See [GPU tiers and backends](../concepts/backends.md). |
| Handle | A 30-bit integer that names a scene object, with the object's slot index and a generation. See [Handles and objects](../concepts/handles.md). |
| Hold mode | A test mode that draws a frame at a fixed time, so each run draws the same image. See [Testing](../guides/testing.md#hold-mode). |
| Instance batch | Many copies of one mesh drawn in one draw, with values that can differ for each copy. See [Instances](../concepts/instances.md). |
| Level of detail (LOD) | A way to draw a mesh with fewer vertices when it is far from the camera. See [Level of detail](../concepts/lod.md). |
| Material | The calls and values that say how a surface looks, such as its color, roughness and maps. See [Materials](../api/materials.md). |
| Mesh | The vertex data of a shape. An object draws a mesh, and any number of objects can share one. See [Geometry](../api/geometry.md). |
| Object | One thing in the scene, such as a mesh, camera, group or light, named by a handle. See [Scene and objects](../api/objects.md). |
| Page module | The module on the page's main thread that creates the engine and keeps the HTML. See [Your first scene](first-scene.md). |
| Prefab | A loaded model that makes copies of its meshes, materials and textures without reading the file again. See [Assets and prefabs](../concepts/assets.md). |
| Quality preset | A named set of limits, such as Low or High, that fits the engine's work to the device. See [Quality presets](../concepts/quality-presets.md). |
| Render worker | The worker that owns the GPU device and replays the frame's draw lists. See [Architecture](../concepts/architecture.md). |
| Residency group | A set of textures that upload together. The first view's group holds the first frame. See [Residency groups](../api/engine.md#residency-groups). |
| Scene | The objects, lights and cameras that the engine draws, made through the sketch's `scene`. See [Scene](../api/scene.md). |
| Setup | The function that `defineSketch` takes. It runs once before the first frame and returns the callbacks. See [Sketch API](../api/sketch.md). |
| Sketch | The TypeScript module that builds and updates a 3D scene. The docs also call the scene itself a sketch. See [Sketch API](../api/sketch.md). |
| Sketch worker | The worker that runs the sketch and the engine core. See [Architecture](../concepts/architecture.md). |
| Slot | One row in the scene's shared arrays, which one object occupies. See [Handles and objects](../concepts/handles.md). |
| Static | An object that the engine recomputes only when a setter changes it. See [Static and dynamic objects](../concepts/static-dynamic.md). |
| Texture | An image that a material reads, such as a color map or a normal map. See [Textures](../api/textures.md). |
| Worker | A browser thread that runs apart from the page's main thread. See [Architecture](../concepts/architecture.md). |
