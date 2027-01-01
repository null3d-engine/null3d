---
id: api/splats
title: Gaussian splats (@null3d/splats)
summary: "createSplats: SPZ files, streamed chunk files and KHR_gaussian_splatting models drawn as Gaussian splats, with detail levels, a budget that follows the preset and the GPU path, and a soft mix with meshes."
---

# Gaussian splats

`@null3d/splats` draws Gaussian splats: clouds of soft, colored ellipsoids that a scan or a
training run produces. A splat has a center, three principal spreads and a rotation, which make its
shape, and a color and an opacity. The add-on draws each one as a camera-facing card that covers
the splat's projected ellipse and fades as a Gaussian, so overlapping splats read as one surface.

<details>
<summary>Technical details: Gaussian splats at a glance</summary>

```mermaid
flowchart LR
    spz["An SPZ file"] --> read["decodeSpz"]
    stream["A splat stream index"] --> pick["The view's chunks"]
    pick --> chunk["An SPZ file for<br/>each chunk"]
    chunk --> read
    gltf["A glTF file with<br/>KHR_gaussian_splatting"] --> handler["The add-on's<br/>extension handler"]
    read --> cut["Chunks, each in<br/>importance order"]
    handler --> model["A model of quads,<br/>one part per chunk"]
    cut --> task["The job worker's<br/>Rust task chooses<br/>the splats"]
    task --> batch["The core packs one<br/>instance batch, which<br/>the engine sorts by depth"]
    batch --> gpu["WebGPU or WebGL2"]
    model --> gpu
```

</details>

![A drone scan of a priory drawn from Gaussian splats.](../images/api/splats/splats-demo.webp)

The splats demo: a drone scan of a priory.

The add-on reads three kinds of file:

- **SPZ**, Niantic's packed form, in its gzip and zstd containers.
- **A splat stream**, an index of chunk files that lets a large cloud start before its whole file
  has downloaded.
- **glTF** models that carry `KHR_gaussian_splatting`. Importing the add-on registers the reader for
  every sketch of the thread, so `assets.loadGltf` loads such a model with no other call.

The package is an add-on. Install it beside the engine. Its source is [`packages/splats`](https://github.com/null3d-engine/null3d/tree/main/packages/splats).

```sh
bun add @null3d/splats
```

```ts
import { defineSketch } from '@null3d/engine';
import { createSplats } from '@null3d/splats';

export default defineSketch(async (ctx) => {
  const { scene } = ctx;
  const camera = scene.createPerspectiveCamera({ position: [0, 1.5, 4], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  const splats = await createSplats(ctx, { url: '/scans/garden.spz' });
  await splats.ready;
  const eye = [0, 0, 0];
  return {
    onUpdate() {
      camera.getPosition(eye);
      splats.update(eye); // choose the splats that draw from where the camera stands
    },
  };
});
```

## A glTF model of splats

```ts
import { defineSketch } from '@null3d/engine';
import '@null3d/splats'; // registers KHR_gaussian_splatting

export default defineSketch(async ({ scene, assets }) => {
  const cloud = await assets.loadGltf('/scans/room.glb');
  scene.instantiate(cloud, { position: [0, 0, 0] });
});
```

The package's [gltf.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/gltf.ts) holds the handler. It turns each splat into four vertices of one mesh, and cuts the model into up to 64 parts
in space, so the transparent pass sorts the parts by depth. The splats inside a part draw in the
file's order. Each part takes `levels: false`, because the shader shapes every quad from its splat,
so the engine plans no levels for it.

## What it draws

Splats draw unlit, through the [unlit surface](../shaders/surface-functions.md#unlit-surfaces) of a
custom material: a splat shows its own color with the fog and the exposure, and no lights, shadows
or reflections. A scan's colors are the colors that its photographs saw, so a scene that shows a
scan as it was captured sets `post.set({ toneMapping: 'none' })`. A splat's color is the light
recorded with it, so choose the scene's light to match the capture.

The card tests the scene's depth, so a splat behind a mesh disappears, and it fades over the last
meters before a mesh, so an intersection is soft rather than a cut. Give `softness` to change that
distance; 0 keeps a hard edge.

The splats of a cloud that `createSplats` draws live in one instance batch. The engine culls the
rows and sorts them back to front in each view, on its job workers, on both GPU paths. The add-on
writes only the rows that its budget keeps. The shader is
[splats.wgsl](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/splats.wgsl).

<details>
<summary>Technical details: how a splat's card is shaped</summary>

A splat's shader computes the covariance that its spreads and rotation make, projects it to the
screen once for each corner of its card, and spans a camera-facing card along the ellipse's own
axes. All three of the splat's spreads add to that ellipse, so a flat splat seen edge on still gets
a card that covers it.

A pixel's place on the card is its distance from the center in standard deviations, so a fragment
fades by it with no math of its own, and the card is a Gaussian, not a disc. A pixel too faint to
show is dropped before it blends.

</details>

## The chunks and their levels

`createSplats` cuts a cloud into chunks of nearby splats, each ordered so that its first splats
cover the most surface: a splat's opacity times the area of its largest cross-section. A prefix of
a chunk is a coarser level of it: all of it, a half, a quarter and an eighth.

Give `update` the camera's place in the world. `camera.getPosition` gives it for a camera with no
parent. For a camera under a parent, such as one on a car, read `camera.getWorldPosition` in `onLateUpdate`,
after the car moves in `onUpdate`. The world getters give `[0, 0, 0]` in the setup and in the first
`onUpdate`, so there use a place that you know.

`update` writes the camera's position and asks a job worker, through `runTask`, which prefix each
chunk draws. Every chunk the budget reaches keeps an eighth of itself first. The budget then
gives the nearest chunks a finer prefix, up to the level that their distance asks for. A budget
too small for every level then thins the whole cloud.

<details>
<summary>Technical details: how chunks choose their detail</summary>

As a chunk is built, the add-on measures how much of the chunk's surface each prefix covers, seen
from three directions. A prefix grows the splats that it keeps by what it leaves uncovered, up to
three times. So a scan's ground of small flat splats draws as the same surface with fewer, larger
splats rather than a sparse one, and a dense cloud whose splats overlap barely grows.

A chunk's level follows its distance measured in the radius of the whole cloud, so a finer cut does
not thin the view. A chunk nearer the camera still keeps more of its splats than a far one. The
budget stops the total. The selection and its distance sort run in the add-on's Rust module on the
job worker, so a large scene costs the sketch's thread nothing.

A change of the camera or of the budget starts a new selection. The core then packs the chosen rows
into the batch in its own memory, so a moved frame copies no rows through the sketch's heap.

</details>

## The budget on each preset

The budget follows the quality preset. On each preset the add-on draws at most:

| Preset | WebGPU | WebGL2 |
| --- | --- | --- |
| Low | 100,000 splats | 50,000 |
| Medium | 250,000 | 120,000 |
| High | 500,000 | 250,000 |
| Ultra | 800,000 | 400,000 |

`setBudget(count)` caps the count below the preset's value, and `capacity` sets the rows that the
batch holds. The add-on's [feature.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/feature.ts)
holds these preset rows. Its [select.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/select.ts),
with [the Rust crate](https://github.com/null3d-engine/null3d/tree/main/crates/null3d-splats),
chooses the splats.

The frame-budget governor, which phones and tablets run by default, lowers the count when frames take too long, and the stats overlay shows
the feature's memory beside the engine's own figures. Its draw records inside the engine's transparent
pass, so the row reads `gpu not measured` and shows no GPU time of its own.

The batch allocates its rows when `createSplats` runs, from the preset in use then. A move to a
higher preset after that draws no more splats, while a move to a lower one draws fewer. A scene
that offers a quality menu at run time passes `capacity` for the highest preset it may reach,
and pays that memory on every preset.

## Waiting for the first view

`createSplats` starts the selection's task and the SPZ reader as it starts, beside the download of
the index or the file. So the first selection and the first chunk's decode wait for neither download. In the splats demo on a simulated phone connection, the SPZ reader is ready at about 4.4 seconds and the first parts show at about 7 seconds.

A whole file appears as its chunks are cut: the first chunks draw while the rest are cut, and a
large file never holds up a frame. `ready` resolves when every chunk of a file is ready. For a
stream, it resolves once the nearest chunks have arrived, which takes about a megabyte of files, or
the nearest chunk alone: the first view draws from those, and the cloud fills in as the rest
arrive.

Call `update` once before you await it. `settle()` resolves once the chosen splats are
packed, and for a stream once the chunks that they need have arrived, which a still picture waits
for.

## A splat stream

A stream lets a large cloud draw before its whole file has downloaded. The page reads a small
index, and the add-on then downloads only the chunks that the view needs, nearest first. The
package's [stream.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/stream.ts)
reads the index, and [chunks.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/chunks.ts)
makes the chunks. A chunk that arrives after the camera moved away stays in memory but takes no
row, so it never draws in the wrong place.

The index is a JSON file:

```json
{
  "format": "null3d.splats.stream",
  "version": 1,
  "count": 400000,
  "chunks": [
    { "url": "chunk-0.spz", "count": 42000, "center": [1.5, 0, -2], "radius": 1.8, "bytes": 820000 }
  ]
}
```

Each chunk is an SPZ file. The add-on orders its splats by importance as it reads them, so a
converter may write them in any order. A chunk's `url` resolves against the index's address.

Give each chunk its `count`, its `center` and its `radius`. The selection needs them before the
file arrives. `bytes` is optional, and the add-on reports a size that it does not know as zero. The
chunks' counts must add up to `count`.

`chunkSplats` and `encodeSpz` make the pieces:

```ts
import { chunkSplats, encodeSpz } from '@null3d/splats';

const { chunks } = await chunkSplats(cloud, { splatsPerChunk: 25_000 });
for (const [i, chunk] of chunks.entries()) {
  const file = await encodeSpz(chunk); // write it as chunk-<i>.spz
}
```

An index that this reader cannot take throws E2112, and a chunk that does not match its index
throws E2113. A chunk that stays unreachable after two retries is reported in the console, and
`splats.failed` counts it. The rest of the cloud keeps drawing. `splats.bytes` gives the cloud's
total size and `splats.loadedBytes` gives the part that has arrived.

## The calls

`createSplats(ctx, options)` makes a cloud from `data`, from the `url` of an SPZ file, or from the `url` of a stream index. `decodeSpz(bytes)` gives the cloud of an SPZ file, and the package's [spz.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/spz.ts) holds it. `colorOfSh(dc, encoded?)` gives the linear color of a first-band spherical-harmonic coefficient. `checkSplats(data, what)` checks a cloud's arrays against the count that it names. Otherwise it throws E2101, whose message names `what`.

The [API reference](reference/splats.md#splats) lists every export of the package and every member of the `createSplats` handle with its type. Call `update(eye)` once a frame, and `setBudget(count)` to cap the count below the preset's value.

## Costs and limits

- One draw for the whole cloud, whose rows the engine culls and sorts. A splat's cost is its card's
  pixels, each an unlit fade and a blend. A large budget suits a fast GPU; the WebGL2 presets are
  lower for that reason.
- The batch holds `capacity` rows. Each row is an instance row with a color. It takes several times
  56 bytes of engine memory and 32 bytes of GPU memory ([Instances](../concepts/instances.md#limits)
  gives the figures).
- The engine also keeps every loaded splat's arrays, about 56 bytes a splat. The stats overlay
  reports only the 56 bytes a row. Without `capacity`, the batch holds the splats that the preset
  and the GPU path may draw, so a phone allocates less than a desktop.
- The add-on reads the first band of each splat's spherical harmonics, which is its base color.
  Higher bands make a color change with the view; the add-on ignores them, which the extension
  allows.
- A glTF model's splats draw in the file's order inside each part. For a large cloud, use an SPZ
  file or a splat stream, whose rows the engine sorts one by one.
- A splat casts no shadow and receives none.
- The cards need the scene's depth copy, which the splat cards' material makes. It
  costs one full-screen pass and one texture of four bytes for each pixel.
- A stream spends one request for each chunk that the view needs. Keep the chunks large enough that
  the requests do not dominate, and small enough that the first view arrives quickly: before that
  view draws, the add-on waits for the nearest chunks whose files fit in a megabyte, and for the
  nearest chunk at least. The rest keep loading behind the frames that draw.

## Errors

| Code | Cause |
| --- | --- |
| E2101 | A cloud whose arrays do not hold the number of splats that it names |
| E2102 | An SPZ file with more splats than the reader takes |
| E2103 | A file that is not an SPZ file, a header that is cut short, or a version the reader does not know |
| E2104 | An SPZ file whose arrays do not match its header, or whose compressed stream is damaged or cut short |
| E2105 | A browser that cannot decompress the file's stream |
| E2106 | A glTF kernel that the add-on does not draw |
| E2107 | A glTF color space that the add-on does not read |
| E2108 | A glTF splat primitive that lacks one of its attributes |
| E2109 | A splat file that the page cannot download |
| E2110 | `createSplats` without data or an address |
| E2111 | A batch without the row colors that the draw needs |
| E2112 | Text that is not a stream index of this version, or chunks that do not hold its count |
| E2113 | A chunk file that does not hold the splats that its index names |
| E2114 | A chunk file that its server cannot answer |

## Related pages

- [Add-on feature draws](feature-draws.md): the draw that the cloud uses, and its many-copies form.
- [Tasks on the job workers](tasks.md): the hook that chooses the splats.
- [Add-on feature descriptions](features.md): the settings, budget and figures that the cloud
  declares.
- [Assets](assets.md#extensions-that-add-ons-read): how an add-on reads a glTF extension.
- [Streaming and the budget](https://github.com/null3d-engine/null3d/tree/main/examples/splats): a 1.7 million splat scan of Bolton Priory, streamed nearest first within the preset's budget.

## API reference

[The API reference](reference/splats.md) lists every export of this page with its type and
description. The package's doc comments make it.
