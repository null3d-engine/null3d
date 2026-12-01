---
id: guides/baked-light-data
title: Baked light data
summary: "One file format for probe grids and light maps baked outside the engine: a probe grid is version 1, a light map is version 2 with binary payloads beside a small metadata file, and the page lists the members, the loading calls, the engine's own bake and the faults that the loader names."
---

# Baked light data

> A probe grid file is version 1. A light map file is version 2, with its texels in binary files beside a small metadata file.

```mermaid
flowchart LR
    bake["A bake in Blender, Unity<br/>or a ray tracer"] --> gridFile["A probe grid file:<br/>version 1, JSON and base64"]
    bake --> mapFile["A light map:<br/>version 2 metadata<br/>and binary payloads"]
    engine["bakeProbes in the sketch"] --> gridFile
    gridFile --> grid["assets.loadLightProbeGrid:<br/>scene.setLightProbeGrid"]
    mapFile --> map["assets.loadLightMap:<br/>a material's lightMap"]
```

A baked light file holds light that a tool worked out before the page runs. The engine reads two kinds: a probe grid for [`scene.setLightProbeGrid`](../api/scene.md#the-light-probe-grid), and a light map for a material's `lightMap`. A tool outside the engine writes the same files that the engine's own [`bakeProbes`](../api/scene.md#the-light-probe-grid) writes. This page is the format's reference, so a bake tool in any language can write a file that the engine reads.

The loader is in [light-probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts) and [assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

## The file

A file is JSON. The reader and writer are in [baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts). Three members come first:

| Member | Value |
| --- | --- |
| `format` | The string `null3d.baked-light` |
| `version` | `1` for a probe grid, `2` for a light map. A reader refuses any other version for its kind |
| `kind` | `probe-grid` or `light-map` |

The rest of the file depends on its kind. A reader ignores members that it does not know. A bake tool may write members that an earlier engine leaves out, and the file still reads. The version number changes only when a reader that predates the file would read it wrongly.

A probe grid's large values are base64 in the JSON. A light map keeps its values in binary files beside the metadata, so the reader never parses or decodes a large text.

## A probe grid

A probe grid file holds the values of `LightProbeGridData`. They are the grid's origin, its spacing, its probe counts, its coefficients and its two masks.

```json
{
	"format": "null3d.baked-light",
	"version": 1,
	"kind": "probe-grid",
	"origin": [0, 1, 0],
	"spacing": [1, 1, 1],
	"counts": [2, 2, 2],
	"coefficients": "AAAAAAAAAD4AAIA+AADAPgAAAD8AACA/AABAPwAAYD8AAIA/AACQPwAAoD8AALA/AADAPwAA0D8AAOA/AADwPwAAAEAAAAhAAAAQQAAAGEAAACBAAAAoQAAAMEAAADhAAABAQAAASEAAAFBAAABYQAAAYEAAAGhAAABwQAAAeEAAAIBAAACEQAAAiEAAAIxAAACQQAAAlEAAAJhAAACcQAAAoEAAAKRAAACoQAAArEAAALBAAAC0QAAAuEAAALxAAADAQAAAxEAAAMhAAADMQAAA0EAAANRAAADYQAAA3EAAAOBAAADkQAAA6EAAAOxAAADwQAAA9EAAAPhAAAD8QAAAAEEAAAJBAAAEQQAABkEAAAhBAAAKQQAADEEAAA5BAAAQQQAAEkEAABRBAAAWQQAAGEEAABpBAAAcQQAAHkEAACBBAAAiQQAAJEEAACZBAAAoQQAAKkEAACxBAAAuQQAAMEEAADJBAAA0QQAANkEAADhBAAA6QQAAPEEAAD5B",
	"validity": "AACAPwAAgD8AAIA/AACAPwAAgD8AAIA/AACAPwAAgD8=",
	"skyVisibility": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
}
```

| Member | Value |
| --- | --- |
| `origin` | The grid's corner of least x, y and z, in meters: three numbers |
| `spacing` | The distance between probes along each axis, in meters: three numbers above 0 |
| `counts` | The probes along each axis: three whole numbers of 2 or more |
| `coefficients` | Base64 of 12 32-bit floats for each probe, little-endian |
| `validity` | Optional. Base64 of one 32-bit float for each probe, from 0 to 1 |
| `skyVisibility` | Optional. Base64 of one 32-bit float for each probe, from 0 to 1 |

The probes run x fastest, then y, then z. Each probe holds four RGB coefficients in the order that the shader reads them:

- L0;
- L1 along y;
- L1 along z;
- L1 along x.

The 12 floats are three for L0 and three for each L1 axis. `bakeProbes` writes the same values. A bake that a tool makes therefore matches the engine's own bake for the same scene.

The coefficients hold the light that the surfaces around the probe bounce back. The validity is 1 where the probe stands in open space, or 0 where geometry encloses it, so its light never leaks through a wall.

The sky visibility is the share of the sky that the probe's rays reached. The engine weights it by how much a surface faces the sky above the horizon. It multiplies that by the environment's live light, so the hour needs no new bake.

A file without the two masks reads as one that baked the sky into its coefficients. Every probe is valid, and no probe adds the live sky. A bake tool that writes version 1 without them keeps the look that its coefficients alone give.

## A light map

A light map file is version 2. Its metadata is small. It names two binary files beside it: the radiance, and for a directional map, the light's direction at each texel. The loader downloads the parts together, and each part counts in `assets.onProgress`.

```json
{
	"format": "null3d.baked-light",
	"version": 2,
	"kind": "light-map",
	"width": 4096,
	"height": 4096,
	"encoding": "rgb8",
	"scale": 1,
	"directionWidth": 2048,
	"directionHeight": 2048,
	"radianceFile": "radiance.bin",
	"directionFile": "direction.bin"
}
```

| Member | Value |
| --- | --- |
| `width`, `height` | The radiance's texels across and down: whole numbers of 1 or more |
| `encoding` | `rgb8`, three bytes per texel in sRGB, or `rgba16float`, eight bytes per texel as little-endian half floats in linear light |
| `scale` | Optional. The factor of each radiance channel's linear value, a finite number of 0 or more. The default is 1 |
| `directionWidth`, `directionHeight` | Optional. The direction payload's texels across and down. The default is the radiance's `width` and `height` |
| `radianceFile` | The radiance file's name, relative to the metadata file's address |
| `directionFile` | Optional. The direction file's name, relative to the metadata file's address |

The radiance file holds exactly `width * height` texels: three bytes each for `rgb8`, or eight bytes each for `rgba16float`. Rows run bottom-up, from the first texel at u = 0, v = 0.

The direction file holds `directionWidth * directionHeight` texels of three signed bytes each. Each byte is one axis of the unit direction times 127, from -127 to 127, and the direction points from the surface toward the light.

`directionWidth` and `directionHeight` may differ from the radiance's size. The engine samples the direction to the radiance's size, and blends its axes bilinearly between direction texels. A material reads both maps through one texture array, so both textures must have one size, format and color space.

Use `rgba16float` for light above 1, such as a window or a lamp that the bake kept bright. It takes 8 bytes for each texel, against 3 for `rgb8`. A `direction` adds its own payload, which is 3 bytes for each direction texel at the size that the metadata names. A `scale` other than 1 also makes the engine store the radiance as `rgba16float`, after it multiplies each linear value, so values above 1 keep their range.

The direction is a unit vector in world space. The engine gives the direction a texture of its own, in the radiance's size, format and color space. The two then share one texture array and one texture binding.

## Load a file

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, materials }) => {
  // A probe grid, ready for the scene.
  const grid = await assets.loadLightProbeGrid('/light/probe-grid.json');
  scene.setLightProbeGrid(grid);

  // A light map, which a material takes as one of its maps. A directional map also bends its
  // light with the material's normal map.
  const map = await assets.loadLightMap('/light/light-map.json');
  const wallTexture = await assets.loadTexture('/tex/wall.png');
  const wall = materials.standard({
    map: wallTexture,
    lightMap: map.texture,
    lightMapDirection: map.directionTexture,
    lightMapIntensity: 2,
  });
  return {};
});
```

`loadLightProbeGrid` gives the texture and the three placement values, so its result goes straight to `scene.setLightProbeGrid`. The grid replaces the environment's diffuse light, as a grid that `bakeProbes` made does. Both calls are [`assets.loadLightProbeGrid` and `assets.loadLightMap`](../api/assets.md#baked-light).

`loadLightMap` gives a texture for a material's `lightMap`. A file with a `directionFile` also gives a `directionTexture`, which a material takes as `lightMapDirection`. The first load of either kind loads the reader, which is about 2 KB after Brotli. A page that reads no baked light file downloads none of it.

A split light map's metadata, radiance and direction download through the asset loader. Each one reports its bytes to `assets.onProgress`, and the two textures report to the setup's decode and upload counts. A host can therefore keep its loading bar moving through the whole load:

```ts
assets.onProgress((loaded, total, url) =>
  page.post('loading', {
    text: 'Loading the baked light',
    detail: `${loaded} of ${total} bytes`,
    value: total > 0 ? loaded / Math.max(total, loaded) : undefined,
  }),
);
```

<details>
<summary>Technical details: the textures that the loader makes</summary>

The radiance texture is an `rgba8unorm` texture in sRGB, or an `rgba16float` texture in linear light. The `rgb8` file's three color bytes become three channels and an opaque fourth, because the engine has no three-channel texture format. A `scale` other than 1 multiplies each linear value and makes an `rgba16float` texture. The direction texture has the radiance's size, format and color space, so a shader reads it through the light map's own binding. The weight costs one texture read and a few arithmetic operations for each pixel of a directional map. A plain map pays a branch.

</details>

With `lightMapDirection`, the engine weights the light map at each pixel. The weight follows how far the shaded normal turns toward the stored direction from the mesh's own normal. A normal map's relief then brightens where it faces the light of the bake and darkens where it turns away. A surface without a normal map keeps the light that the bake gave it.

## Migrate a version 1 light map

Version 1 light maps are retired. A version 1 file held its radiance and direction as base64 strings in the JSON. The reader refuses such a file with [E1434](../errors/E1434.md), and the message names the split format.

Regenerate the bake in version 2:

1. Write the radiance texels to a binary file, with rows bottom-up.
2. Write the direction texels, if any, to a second binary file, with three signed bytes for each texel.
3. Write a small JSON metadata file with `version` 2, the sizes, the encoding and the two file names.

The engine reads a split light map without parsing its texels as text. A start then does not wait for a multi-megabyte JSON parse or a base64 decode. Probe grids stay at version 1, and a version 1 probe-grid file still reads.

## Save a grid that the engine baked

[`assets.lightProbeGridFile`](../api/assets.md#baked-light) writes the file of a grid that [`bakeProbes`](../api/scene.md#the-light-probe-grid) made. Send the bytes to your server, or save them from the page. The bake is in [light-probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts), and the writer is in [baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

```ts
import { defineSketch, bakeProbes } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  const environment = await assets.skyEnvironment();
  scene.setEnvironment(environment);
  const bake = bakeProbes(scene, { box: { min: [-12, 0, -12], max: [12, 8, 12] }, environment });
  const grid = bake.finish();
  const file = await assets.lightProbeGridFile(grid);
  // `file` is a Uint8Array of the JSON text, which loadLightProbeGrid reads again.
  return {};
});
```

## What the loader checks

`loadLightProbeGrid` and `loadLightMap` throw [E1434](../errors/E1434.md) for a file whose contents do not agree with its own members. The message names the fault, which is one of these. The checks are in [baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts). The faults are:

- a missing or wrong `format` member, or text that is not JSON;
- a `version` that the file's kind does not take;
- a `kind` other than the one that the call reads;
- text that stops before its JSON is complete, as a cut-short download leaves it;
- a `spacing` of 0 or less, or `counts` outside the grid's limits;
- a `coefficients` payload whose floats are not 12 for each probe in `counts`;
- a `validity` or a `skyVisibility` payload whose floats are not one for each probe, or a value outside 0 to 1;
- a `width`, a `height` or a direction side outside the texture's limits, or an unknown `encoding`;
- a `scale` that is not a finite number of 0 or more;
- a missing file name, or a payload whose bytes do not match the size that the metadata gives;
- a payload that is not base64.

A download that fails, or a reader that does not load, throws one of the loader errors that [Assets](../api/assets.md#errors) lists.

## Limits

- A grid takes at most 256 probes along x, 256 along y and 62 along z.
- A light map's side is at most 4,096 texels, for the radiance and for the direction. One payload is at most 256 MiB, as every texture file is.
- The grid's texture takes about 32 bytes of GPU memory for each probe. A grid of 24 x 8 x 24 probes takes about 157 KiB.
- A light map's texture takes 4 bytes for each texel from `rgb8`, and 8 from `rgba16float`. A direction adds a texture of the same size and format. A `scale` other than 1 makes both `rgba16float`.

<details>
<summary>Technical details: how the grid's texture is laid out</summary>

The grid's texture is cut into four sub-volumes. Three hold the coefficients, the first with the probe's own color and one direction's red. The fourth holds the validity and the sky visibility. The z side carries a padding slice at either end of every sub-volume.

</details>

## Needle light maps

This path reads a glTF model's own light maps. It does not read a baked light file, and it throws no E1434 for one.

A model made for [Needle's viewer](https://engine.needle.tools/) carries its light maps in glTF's `NEEDLE_lightmaps` extension. Each node's `MeshRenderer` in `NEEDLE_components` names the map that it reads. It also names the scale and offset that place the bake on its mesh. The loader is in [gltf-parse.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf-parse.ts). It gives each such node's material the map:

- The texture keeps the file's bytes, and the material decodes its RGBM texels: each color is multiplied by the texel's alpha times 8, then the sRGB transfer turns it linear. The texture is read in linear color for that reason.
- The map reads the second texture coordinates. A mesh without a second set reads its first, as Needle's viewer does.
- The renderer's `lightmapScaleOffset` places the bake, and Needle's offset counts rows from the top, so the vertical offset flips in the engine.
- A skybox or reflection map that the extension registers is left out, and so is a pointer to a file that is not a texture of the model.

The loader makes a material for each node that places a light map of its own, so each bake lands where the file put it.

## Related pages

- [The light probe grid](../api/scene.md#the-light-probe-grid): `bakeProbes`, `scene.setLightProbeGrid` and the grid's settings.
- [Assets API: baked light](../api/assets.md#baked-light): the loading calls and the file members.
