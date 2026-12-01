---
id: guides/baked-light-data
title: Baked light data
summary: "One file format for probe grids and light maps baked outside the engine: the JSON members, base64 payloads, the loading calls, the engine's own bake, and the faults that the loader names."
---

# Baked light data

> The format is stable: version 1 holds the members that this page lists.

```mermaid
flowchart LR
    bake["A bake in Blender, Unity<br/>or a ray tracer"] --> file["A baked light file:<br/>JSON and base64 texels"]
    engine["bakeProbes in the sketch"] --> file
    file --> grid["assets.loadLightProbeGrid:<br/>scene.setLightProbeGrid"]
    file --> map["assets.loadLightMap:<br/>a material's lightMap"]
```

A baked light file holds light that a tool worked out before the page runs. The engine reads two kinds: a probe grid for [`scene.setLightProbeGrid`](../api/scene.md#the-light-probe-grid), and a light map for a material's `lightMap`. A tool outside the engine writes the same file that the engine's own [`bakeProbes`](../api/scene.md#the-light-probe-grid) writes. This page is the format's reference, so a bake tool in any language can write a file that the engine reads.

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

`loadLightMap` gives a texture for a material's `lightMap`. A file with a `direction` also gives a `directionTexture`, which a material takes as `lightMapDirection`. The first load of either kind loads the reader, which is about 2 KB after Brotli. A page that reads no baked light file downloads none of it.

<details>
<summary>Technical details: the textures that the loader makes</summary>

The radiance texture is an `rgba8unorm` texture in sRGB, or an `rgba16float` texture in linear light. The file's three color bytes become three channels and an opaque fourth, because the engine has no three-channel texture format. The direction texture has the radiance's size and format, so a shader reads it through the light map's own binding. The weight costs one texture read and a few arithmetic operations for each pixel of a directional map, and a plain map pays a branch.

</details>

With `lightMapDirection`, the engine weights the light map at each pixel by how far the shaded normal turns toward the stored direction from the mesh's own normal. A normal map's relief then brightens where it faces the light of the bake and darkens where it turns away. A surface without a normal map keeps the light that the bake gave it.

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

## The file

A file is JSON. The reader and writer are in [baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts). Three members come first:

| Member | Value |
| --- | --- |
| `format` | The string `null3d.baked-light` |
| `version` | The whole number `1`. A reader refuses any other version |
| `kind` | `probe-grid` or `light-map` |

The rest of the file depends on its kind. A reader ignores members that it does not know. A bake tool may write members that an earlier engine leaves out, and the file still reads. The `version` number changes only when a reader that predates the file would read it wrongly.

The large values are base64. Decode them as bytes, not as text.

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

The sky visibility is the share of the sky that the probe's rays reached. The engine weights it by how much a surface faces the sky above the horizon, and multiplies it by the environment's live light, so the hour needs no new bake.

A file without the two masks reads as one that baked the sky into its coefficients: every probe is valid, and no probe adds the live sky. A bake tool that writes version 1 without them therefore keeps the look that its coefficients alone give.

## A light map

```json
{
	"format": "null3d.baked-light",
	"version": 1,
	"kind": "light-map",
	"width": 2,
	"height": 2,
	"encoding": "rgb8",
	"radiance": "/wAAAP8AAAD/////",
	"direction": "AH8AfwAAAAB/gQAA"
}
```

| Member | Value |
| --- | --- |
| `width`, `height` | The texels across and down: whole numbers of 1 or more |
| `encoding` | `rgb8`, three bytes per texel in sRGB, or `rgba16float`, eight bytes per texel as little-endian half floats in linear light |
| `radiance` | Base64 of the texels, rows along v from the first texel at u = 0, v = 0 |
| `direction` | Optional. Base64 of three signed bytes per texel, from -127 to 127: each axis of the unit direction times 127, rounded. A reader divides each byte by 127 |

Use `rgba16float` for light above 1, such as a window or a lamp that the bake kept bright. It takes 8 bytes for each texel, against 3 for `rgb8`. A `direction` adds 3 bytes for each texel: a directional light map takes twice the memory of an `rgb8` radiance.

The direction is a unit vector in world space, and it points from the surface toward the light. The engine gives the direction a texture of its own, in the radiance's size and format, so the two share one texture array and one texture binding.

## What the loader checks

`loadLightProbeGrid` and `loadLightMap` throw [E1434](../errors/E1434.md) for a file whose contents do not agree with its own members. The message names the fault, which is one of these. The checks are in [baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

- a missing or wrong `format` member, or text that is not JSON;
- a `version` that this engine does not read;
- a `kind` other than the one that the call reads;
- text that stops before its JSON is complete, as a cut-short download leaves it;
- a `spacing` of 0 or less, or `counts` outside the grid's limits;
- a `coefficients` payload whose floats are not 12 for each probe in `counts`;
- a `validity` or a `skyVisibility` payload whose floats are not one for each probe, or a value outside 0 to 1;
- a `width` or a `height` outside the texture's limits, or an unknown `encoding`;
- a `radiance` or a `direction` payload whose bytes do not match the file's size;
- a payload that is not base64.

A download that fails, or a reader that does not load, throws one of the loader errors that [Assets](../api/assets.md#errors) lists.

## Limits

- A grid takes at most 256 probes along x, 256 along y and 62 along z.
- A light map's side is at most 4,096 texels, and one payload is at most 256 MiB, as every texture file is.
- The grid's texture takes about 32 bytes of GPU memory for each probe, so a grid of 24 x 8 x 24 probes takes about 157 KiB. A light map's texture takes 4 bytes for each texel from `rgb8`, and 8 from `rgba16float`.

<details>
<summary>Technical details: how the grid's texture is laid out</summary>

The grid's texture is cut into four sub-volumes: three hold the coefficients, the first with the probe's own color and one direction's red, and the fourth holds the validity and the sky visibility. The z side carries a padding slice at either end of every sub-volume.

</details>

## Needle light maps

This path reads a glTF model's own light maps. It does not read a baked light file, and it throws no E1434 for one.

A model made for [Needle's viewer](https://engine.needle.tools/) carries its light maps in glTF's `NEEDLE_lightmaps` extension, and each node's `MeshRenderer` in `NEEDLE_components` names the map that it reads and the scale and offset that place the bake on its mesh. The loader is in [gltf-parse.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf-parse.ts). It gives each such node's material the map:

- The texture keeps the file's bytes, and the material decodes its RGBM texels: each color is multiplied by the texel's alpha times 8, then the sRGB transfer turns it linear. The texture is read in linear color for that reason.
- The map reads the second texture coordinates. A mesh without a second set reads its first, as Needle's viewer does.
- The renderer's `lightmapScaleOffset` places the bake, and Needle's offset counts rows from the top, so the vertical offset flips in the engine.
- A skybox or reflection map that the extension registers is left out, and so is a pointer to a file that is not a texture of the model.

The loader makes a material for each node that places a light map of its own, so each bake lands where the file put it.

## Related pages

- [The light probe grid](../api/scene.md#the-light-probe-grid): `bakeProbes`, `scene.setLightProbeGrid` and the grid's settings.
- [Assets API: baked light](../api/assets.md#baked-light): the loading calls and the file members.
- [E1434](../errors/E1434.md): the error for a file that the loader refuses.
