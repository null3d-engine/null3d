---
id: guides/baked-light-data
title: Baked light data
summary: "Baked light outside the engine: a probe grid is one JSON file, and a light map is a small metadata file with binary radiance and direction payloads beside it. The page lists the members, the loading calls, the engine's own bake and the faults that the loader names."
---

# Baked light data

A baked light file holds light that a tool worked out before the page runs. The engine reads two kinds: a probe grid for [`scene.setLightProbeGrid`](../api/environment.md#the-light-probe-grid), and a light map for a material's `lightMap`. A tool outside the engine writes the same files that the engine's own [`bakeProbes`](../api/environment.md#the-light-probe-grid) writes. This page is the format's reference, so a bake tool in any language can write a file that the engine reads.

<details>
<summary>Technical details: Baked light data at a glance</summary>

```mermaid
flowchart LR
    bake["A bake in Blender, Unity<br/>or a ray tracer"] --> gridFile["A probe grid file:<br/>JSON and base64"]
    bake --> mapFile["A light map:<br/>metadata and binary<br/>payloads"]
    engine["bakeProbes in the sketch"] --> gridFile
    gridFile --> grid["assets.loadLightProbeGrid:<br/>scene.setLightProbeGrid"]
    mapFile --> map["assets.loadLightMap:<br/>a material's lightMap"]
```

</details>

The loader is in [light-probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts) and [assets.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/assets.ts).

## The file

A probe grid file is one JSON file with its coefficients in base64. A light map file is a small metadata file, with its radiance and direction texels in binary files beside it.

A file is JSON. A probe grid's reader and writer are in [baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts). A light map's format contract and reader are in [`@null3d/baked-light/payload`](https://github.com/null3d-engine/null3d/blob/main/packages/baked-light/payload.js), which the engine uses. Three members come first:

| Member | Value |
| --- | --- |
| `format` | The string `null3d.baked-light` |
| `version` | The kind's major version: `1` for a probe grid, `2` for a light map. A reader accepts its kind's current version and the previous one |
| `kind` | `probe-grid` or `light-map` |
| `requires` | Optional. A list of feature names that a reader must understand. A reader refuses a name that it does not know |
| `generator` | Optional. The name of the tool that wrote the file |
| `extras` | Optional. An object of the tool's own notes, such as the hashes of the files that the bake read |

The rest of the file depends on its kind. A reader ignores members that it does not know. A bake tool may write members that an earlier engine leaves out, and the file still reads.

The version is the major version. It changes only when a reader that predates the file would read it wrongly. A reader accepts its kind's current version and the previous one, so a file written today keeps loading after the next breaking change. The window is one wide today: a probe grid takes version 1, and a light map takes version 2. Each kind has had one readable major. A version outside the window is refused.

A member that a reader must understand is not left to the version alone. The file names the feature in `requires`, and a reader that lacks it refuses the file and names the feature. A member that only adds information does not belong in `requires`: it goes under `generator` or `extras`, which every reader accepts.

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
| `coefficients` | Base64 of 12 32-bit floats for each probe, little-endian. [`half-float`](#a-probe-grid-with-a-live-bounce) makes them 16-bit |
| `validity` | Optional. Base64 of one 32-bit float for each probe, from 0 to 1 |
| `skyVisibility` | Optional. Base64 of one 32-bit float for each probe, from 0 to 1 |
| `fixedCoefficients` | Optional. Base64 of 12 floats for each probe, the same order as `coefficients`: the fixed bounce of lamps and glowing surfaces, beside the white-sky bounce of a `live-bounce` grid. Needs `live-bounce` and the [`fixed-bounce`](#a-probe-grid-with-a-live-bounce) feature. `half-float` makes them 16-bit |
| `closed` | Optional. `true` where no probe inside the bake's box sees the sky, as in a closed room. The environment then lights nothing past the grid's box |

The probes run x fastest, then y, then z. Each probe holds four RGB coefficients in the order that the shader reads them:

- L0;
- L1 along y;
- L1 along z;
- L1 along x.

The 12 floats are three for L0 and three for each L1 axis. `bakeProbes` writes the same values. A bake that a tool makes therefore matches the engine's own bake for the same scene.

The coefficients hold the light that the surfaces around the probe bounce back. The validity is 1 where the probe stands in open space, or 0 where geometry encloses it, so its light never leaks through a wall.

The sky visibility is the share of the sky that the probe's rays reached. The engine weights it by how much a surface faces the sky above the horizon. It multiplies that by the environment's live light, so the hour needs no new bake.

A file without the two masks reads as one that baked the sky into its coefficients. Every probe is valid, and no probe adds the live sky. A bake tool that writes a probe grid without them keeps the look that its coefficients alone give.

### A probe grid with a live bounce

A grid that `bakeProbes` baked with [`liveBounce`](../api/environment.md#a-bounce-that-follows-the-sun) writes the same members, with `live-bounce` and `half-float` in `requires`, `fixed-bounce` too when it has fixed bounce, and `later-bounces` when it holds more than one bounce:

| Name | What it says |
| --- | --- |
| `live-bounce` | The coefficients hold the light that the surroundings send back under a white sky, and the engine multiplies them by the live sky and sun. `skyVisibility` holds four numbers for each probe |
| `fixed-bounce` | `fixedCoefficients` holds the fixed bounce of the scene's lamps and glowing surfaces, which the engine adds without the live sky and sun. Needs `live-bounce` |
| `later-bounces` | The coefficients hold the light of more than one bounce. The engine then leaves out [the formula that warms pale corners](../api/materials.md#warm-corners), which stands for the same light. A plain grid may name it too. A tool that follows light through every bounce names it |
| `half-float` | The base64 members hold 16-bit floats in place of 32-bit floats, so the file is about half the size |

The four numbers of `skyVisibility` give the sky that a surface sees by its direction. The first is the average share. The other three are the change along y, z and x, for a surface that faces that axis. An engine that lacks any listed feature refuses the file and names the feature.

## A light map

A light map file is a small metadata file. It names two binary files beside it: the radiance, and for a directional map, the light's direction at each texel. The loader downloads the parts together, and each part counts in `assets.onProgress`.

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
| `scale` | Optional. The factor of each radiance channel's linear value, a finite number of 0 or more. The default is 1. An `rgb8` map applies it where materials sample the map. An `rgba16float` map stores its values times the factor. The stored value is incident irradiance E: the shader multiplies it by the material's diffuse color once and by 1/π once. A bake that stores E/π multiplies by π when it converts to this convention, or carries the π in the material's `lightMapIntensity`. A physical bake also keeps a specular share in the interreflection that the engine's Lambert term does not model. The engine therefore draws an estimated 2 to 5% brighter indirect on rough dielectrics |
| `minRadiance` | Optional. The least light that a covered texel decodes to, in linear light after `scale`, as the encoder records it. The reader keeps it in `metadata` and applies nothing. `assets lightmap-report` prints it as the recorded floor |
| `directionWidth`, `directionHeight` | Optional. The direction payload's texels across and down. The engine samples the payload to half the radiance's sides. The default is the radiance's `width` and `height` |
| `radianceFile` | The radiance file's name, relative to the metadata file's address |
| `directionFile` | Optional. The direction file's name, relative to the metadata file's address |

The radiance file holds exactly `width * height` texels: three bytes each for `rgb8`, or eight bytes each for `rgba16float`. Rows run from the first payload row to the last.

A mesh reads the first payload row where its v = 0. For a glTF model, v counts from the top of a texture image, so the first payload row is the map's top row. A bake that numbers rows from the bottom, as Blender does, turns each payload's rows over as it writes them.

The encoder keeps the radiance EXR's size, so a 4,096-texel bake makes a 4,096-texel map. To encode at 2,048, bake or resample the EXR to 2,048 first. The direction payload may be half the radiance's size: `assets lightmap direction --size 2048` writes the second mip level's size for a 4,096 map, so the load does not resample it.

The engine guarantees format version 2. It refuses a version outside its window, refuses an unknown name in `requires`, and ignores `generator` and `extras`. The encoder writes `generator` and its source hashes under `extras`, and writes no `requires` entry, because the format has no required feature. A texel outside the model's light map coordinates stays exactly zero. The loader pads each lit island by `padding` texels, 8 by default, so a sample beside an island reads the island's edge. Zero texels joined to the page's edge are gutter; zero texels that lit texels enclose raise W1440.

The direction file holds `directionWidth * directionHeight` texels of three signed bytes each. Each byte is one axis of the unit direction times 127, from -127 to 127, and the direction points from the surface toward the light. The direction payload has the same row order as the radiance.

`directionWidth` and `directionHeight` may differ from the radiance's size. The engine samples the direction to the light map texture's second mip level: half the radiance's sides, or 1 where a side is 1. It blends the axes bilinearly between the file's texels. The texture holds the radiance at level 0 and the direction at level 1. Both levels use the texture's one format and color space, so no second texture is needed.

Use `rgba16float` for light above 1, such as a window or a lamp that the bake kept bright. It takes 8 bytes for each texel, against 3 for `rgb8`. A `direction` adds its own payload, which is 3 bytes for each direction texel at the size that the metadata names.

An `rgb8` map keeps its 8-bit sRGB texture at any `scale`. Each material that takes it as `lightMap` multiplies its `lightMapIntensity` by the scale where it samples the map. So a bake at any scale takes the memory of `rgb8`, and a scale above 1 holds light up to the scale in 8-bit steps. `LightMapData.scale` gives the file's scale, and the material keeps the intensity that the sketch gave.

The direction is a unit vector in world space. The engine stores it in the light map's own texture at level 1, in the same format and color space as the radiance. The shader reads the radiance at level 0 and the direction at level 1 through the one binding. A directional map therefore needs no second texture, no second map binding and no second WebGL2 texture unit. A 1 x 1 light map holds its direction in a second texture instead, because a one-texel texture has no second level on either GPU path.

## Bake in Blender

Cycles bakes the light. The bake holds the light that falls on the surface, not the surface's
colour, so one bake lights every material that takes it.

1. Give the bake target a second set of texture coordinates inside 0 to 1. A glTF file calls that
   set `TEXCOORD_1`, and the light map reads it.
2. Set the bake type to `DIFFUSE`. Turn Direct on. Turn Indirect off for a bake of the lights
   alone, or on to keep the bounce. Turn Color off, so the surface's colour does not darken the
   bake.
3. Set the margin to about 4 texels. The encoder writes zero outside the chart, so it replaces
   the bake margin; the engine's load pads the chart's edge. The margin is therefore optional.
4. Bake to a 32-bit float OpenEXR that holds scene-linear radiance. The encoder takes the file's
   values as linear light, so a display transform would encode every texel too dark. Blender's
   `save_render` writes the bake buffer itself, and a plain image save runs the display transform.
   The encoder reads the EXR's first row as the row that a glTF mesh samples at v = 0, which is
   the image's top row. Blender's bake and its glTF export already agree on that row. The fixture
   in `tests/pages/assets/light/lightmap-bake` proves it: the light stands over one corner, and its
   brightest texel is in the first payload row.
5. Encode the bake. The model's light map coordinates give the chart mask, and the command writes
   the metadata, the radiance payload and, with a direction, the direction payload:

```bash
bunx @null3d/cli assets lightmap encode bake/radiance.exr bake/light-map.json --gltf bake/model.glb
```

   The mask keeps a hidden face's chart, because a bake wrote its texels. The mask takes every
   visible primitive that carries the set. A model with charts that the game does not target gives
   `--include <node>` for each node that it does, and the other chart-bearing nodes stay out of the
   mask, the percentile and the zero fill. A name that matches no drawn node is refused, so a typo
   cannot shrink the mask silently. A `--min-radiance` floor
   lifts the darkest covered texels. The scale is bounded by the atlas's peak, so a floor below the
   peak keeps the page's variation.

   An atlas with no lit texel takes the floor as its scale, so its file decodes to the floor. When
   the peak sets the scale the command says so, and a floor at or above the peak is refused with
   both values named.

6. Blender cannot bake a light's direction. Trace it from the model's light map coordinates and
   the lights, then encode it with the radiance:

```bash
bunx @null3d/cli assets lightmap direction bake/model.glb bake/direction.json --size 1024
bunx @null3d/cli assets lightmap encode bake/radiance.exr bake/light-map.json --gltf bake/model.glb --direction bake/direction.json
```

The direction command reads the model's `KHR_lights_punctual` lights. A model with no such lights
takes a small light list with `--lights`, whose lights are placeable by hand. The tracer casts a
shadow with every drawn triangle, so a wall without light map coordinates still blocks the light.
It leaves out a hidden face, so only drawn triangles cast shadows.

### Which files hold linear light

A file that holds scene-linear radiance stores the light's measured values. A display-encoded file
stores values that a screen transform made for viewing. A reader that takes such bytes as linear
encodes the light too dark. The tools split as this table shows:

| Tool or file | What it reads or writes | Light that it holds |
| --- | --- | --- |
| `bunx @null3d/cli assets lightmap encode` | reads a radiance EXR and, with `--direction`, a direction EXR | scene-linear radiance and direction vectors; it writes `rgb8` or `rgba16float` payloads |
| `bunx @null3d/cli assets lightmap direction` | reads a model and its lights; writes a metadata file and a direction payload | no EXR; three signed bytes for each direction texel |
| `bunx @null3d/cli assets env` | reads a Radiance (`.hdr`) or OpenEXR (`.exr`) image | scene-linear radiance, which it filters into a KTX2 environment |
| `bunx @null3d/cli assets lightmap-report` | reads a light map's metadata and payloads | `rgb8` sRGB bytes or `rgba16float` linear half floats; never an EXR |
| `bunx @null3d/cli assets lightmap-diff` | reads two light maps' metadata and payloads | the same as the report; never an EXR |
| `tools/lightmap-bake/bake.py` | writes `radiance.exr` with `save_render` | scene-linear radiance |

The fixture folder also holds `radiance-srgb.exr`, the same bake saved through the display
transform. It is a negative fixture: the test encodes it and checks that the result is far darker
than the analytic light. A file saved that way is not a valid input.

### The direction of a bake

The direction tool writes one unit vector per texel, from the surface toward the light, in the
model's glTF world frame, which is y-up. Each axis is a signed byte times 127, and the rows match
the radiance. The engine uses the vector only to weight the baked light by the surface's
half-Lambert term against the bake's, so a normal map's relief follows the baked light.

The tool sums the unit vectors toward the lights that reach the texel. Each light is weighted by its
luminance, the cosine at the texel, its distance falloff, its spot cone and the area it covers. A
light's range cuts it off, as the engine's live lights do. This geometry-weighted sum with the range
cut is the contract for a map that the same lights baked. A map baked by a tool that ignored the
lights' ranges, such as an older per-light direct-luminance map, takes `--no-range-cut`, which
treats every light as unbounded.

With `--lights`, a small JSON file gives the lights in the scene's frame:

```json
{
	"lights": [
		{ "type": "point", "position": [0, 2, 0], "intensity": 10, "range": 8 },
		{ "type": "spot", "position": [1, 2, 0], "direction": [0, -1, 0], "range": 8, "outerConeAngle": 0.5 },
		{ "type": "area", "position": [0, 2, 1], "direction": [0, -1, 0], "width": 1, "height": 1 }
	]
}
```

Each light names its type, `directional`, `point`, `spot` or `area`, and takes `position`,
`direction`, `color`, `intensity`, `range`, `innerConeAngle`, `outerConeAngle`, `width`, `height`
and `samples`. A z-up list takes `--lights-axis z-up`, which turns its places and directions into
the scene's y-up frame.

A bake's direction file and the tool's output may differ. The engine accepts a median turn of at
most 1 degree and a 99th percentile of at most 5 degrees over the lit texels. A direction byte
rounds by less than half a degree, and `assets lightmap-diff` counts a turn past 5 degrees by
default.


### The brightness of a physical bake

A `DIFFUSE` bake holds the light that leaves a white surface, which is the cosine-weighted
irradiance divided by pi. The engine renders a light map as:

```
L_out = diffuse color × (1/pi) × map value × scale × lightMapIntensity × direction weight
        × (1 - F_spec) × occlusion × exposure
```

The map value is the sRGB-decoded texel of an `rgb8` map. An `rgba16float` map stores the EXR's
value times the scale, and the load applies the scale. The diffuse color is the base color times
`(1 - metalness)`, so a full metal takes exactly zero from the map. `F_spec` is the share of the
light that the specular layer reflects instead of passing to the diffuse layer, which is small for
a matte dielectric. The direction weight is 1 without a direction map, and 1 where the shaded
normal equals the bake's normal. Occlusion is the material's and the screen's shade.

A map that holds E/pi therefore takes `lightMapIntensity` of pi. A matte dielectric with no
occlusion and an exposure of 1 then draws `diffuse color × map value × scale`. A bake from a tool
that already holds irradiance, rather than E/pi, takes an intensity of 1.

A full-metal texel stores zero, and the engine's diffuse color is zero at metalness 1, so the map
adds nothing there. A partial metal stores the incident field; the engine's `(1 - metalness)` factor
scales it, so the baker does not pre-multiply the map by the metalness.

The engine adds the scene's ambient and hemisphere lights to every surface, and the environment's,
the probes' and the probe grid's diffuse light unless the material sets `environmentDiffuse: false`.
A scene that lights only from the bake therefore sets no ambient or hemisphere light intensity, and
gives each light-mapped material `environmentDiffuse: false`. The map's specular-origin light is
incident light that the diffuse layer answers, so it is not the surface's own gloss. The engine's
live gloss remains: the environment's and the reflection probes' specular reflection, which the map
does not hold. A material that needs that reflection keeps it with `environmentDiffuse: false`,
which drops only the diffuse share.

```ts
const map = await assets.loadLightMap('/light/light-map.json', { uvSet: 1 });
material.setMaps({ lightMap: map.texture, lightMapDirection: map.directionTexture });
material.set({ lightMapIntensity: Math.PI, environmentDiffuse: false });
```

A material that needs another exposure multiplies pi by its own factor.

### A physical bake with a caustic tail

The encoder bounds the scale by the atlas's peak, so no value lies above 1 in the normalised map.
Its default maps the 99.9 percentile to 0.9 when that mapping needs the larger scale. A caustic
tail is the atlas's peak, so the peak sets the scale: the typical light moves down the curve, and
the median lit texel can fall below the encoder's byte floor, where rounding or the floor's lift
changes it. A percentile of 99.5 does not help, because the peak still bounds the scale.

An explicit scale, `--scale <value>`, takes the place of the peak bound. Set it from the body of
the map, for example the value at the 99.5 percentile divided by 0.9. The typical light then uses
the byte range, and the caustic lies above the scale: it clips to white in an `rgb8` map, and an
`rgba16float` map holds it above 1. The file's scale gives the EXR's values back within the
encoding's rounding, below the scale.

A map whose caustic detail matters takes `rgba16float`; an `rgb8` map clips the caustic. An
ordinary bake, whose brightest texels are the light itself, keeps the default percentile.


`tools/lightmap-bake/bake.py` bakes the test fixture: a white floor under one point light, at 32 x
32 texels. Run it with Blender 5.3 or newer:

```bash
blender --background --factory-startup --python tools/lightmap-bake/bake.py -- <folder>
```

CI has no Blender. The committed fixture and its encoded file are checked by
`packages/cli/src/assets/lightmap.test.ts`, which encodes the EXR again and compares the payload.
Run the script again only to make a new fixture.

## Large baked maps

A directional map larger than one texel is one texture of two levels. The radiance fills level 0 at the file's `width` and `height`. The direction fills level 1 at half those sides. A coarser direction file is sampled up to that size, and no option stores the direction coarser while the two levels share the one texture.

| Radiance, 4,096 x 4,096 | Radiance level | Direction level | Together |
| --- | --- | --- | --- |
| `rgb8`, any `scale` | 64 MiB | 16 MiB | 80 MiB |
| `rgba16float` | 128 MiB | 32 MiB | 160 MiB |

The loader holds the downloaded payloads and one combined level buffer on the page's JavaScript heap. While padding is on, it also makes a padded copy of each payload, a mask byte for each texel and a list with 4 bytes for each unlit texel. It adds a resampled direction copy only when the file's size differs from the level size, and uses a file already at half size in place.

The loader then copies both levels into the engine's shared memory, so the map must fit [the memory maximum](../api/engine.md#memory) and the [texture memory budget](../concepts/quality-presets.md#texture-memory).

The peak also takes those host copies, which the memory maximum does not count.

The engine frees its copy once the upload finishes. [`engine.texturesResident`](../api/engine.md#wait-for-the-first-frame) resolves after the upload, so a large map holds back the scene's ready report.

For a very large venue:

- keep the radiance at 4,096 texels a side or less, and at `textures.maxSize` where a device allows less;
- prefer `rgb8` when its light fits at its `scale`, because it takes half the memory of `rgba16float`;
- give surfaces that do not need 4,096 texels a smaller map or a tile of their own;
- raise the memory maximum only after a measurement on the device, up to 4,096 MiB.

For a map larger than one texel, the loader builds one texture and no radiance-sized direction array. The radiance and the direction occupy level 0 and level 1 of that texture. A 1 x 1 radiance has no second level, so its direction takes a separate texture in the light map's array. The [Assets API](../api/assets.md#baked-light) gives the loading calls.

## Load a file

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, materials }) => {
  // A probe grid, ready for the scene.
  const grid = await assets.loadLightProbeGrid('/light/probe-grid.json');
  scene.setLightProbeGrid(grid);

  // A light map, which a material takes as one of its maps. A directional map also bends its
  // light with the material's normal map. A bake usually places its light map on the second set
  // of texture coordinates, so this reads that set.
  const map = await assets.loadLightMap('/light/light-map.json', { uvSet: 1 });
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

`loadLightMap` gives a texture for a material's `lightMap`. A file with a `directionFile` also gives a `directionTexture`, which is the same texture: its second mip level holds the direction, and a material takes it as `lightMapDirection`. The first load of either kind loads the reader, which is about 5.3 KB after Brotli. A page that reads no baked light file downloads none of it.

The texture reads the set of texture coordinates that the load's `uvSet` option names: 0, the first set, unless the option gives 1. A bake usually places its light map on the mesh's second set, as the example above does, so pass `{ uvSet: 1 }` for it. A mesh with only one set gives its first set to the map.

The loader pads each lit island at load, so a sample beside it reads the island's edge instead of the unlit space. `padding` sets the ring's width in texels at the radiance's resolution, and the default is 8. The direction takes a ring of half as many texels, rounded up. Padding is in memory only, a large map copies each payload once during the build, the padded direction stays beside the map, and a ring of 0 turns it off.

The result keeps the metadata file's JSON as `metadata`, frozen, with the members that the engine does not read. A bake tool can record there what it baked, such as a hash of each scene file. A page or a test can then read it to refuse a stale bake.

`warnings` lists what the load found, each as a `{ code, message }`. The console also prints each one, as `null3D W1441: <message>`. A test asserts the codes, which stay fixed while a message's words change. [What the loader checks](#what-the-loader-checks) lists them.

`report: true` measures the map as it loads and gives the figures as `report`. `report.file` describes the payloads as the bake wrote them. `report.loaded` describes the textures after the padding and the resample.

Each gives the radiance's zero texels and, for a directional map, the direction's lengths, axes and zero texels under lit radiance.

Each also counts the radiance's near-black texels, with the line as `minRadiance`. A texel is near-black when its largest channel, in linear light after the map's `scale`, is below the line. The line lies midway between the decodes of sRGB bytes 7 and 8, about 0.0023, for both encodings. So byte 7 is near-black and byte 8 is not, in an `rgb8` page and as the nearest half float alike.

Such a texel draws black on the screen, though it is not exactly zero. A dark bake is no fault, so no warning reads the near-black count. A material can lift such texels with [`lightMapMinRadiance`](#the-least-light-a-map-draws), in the same decoded units.

Each also counts the texels at or below the byte-8 floor as `dimmest`. Their largest channel, decoded from the stored code at scale 1, is at or below the light of sRGB byte 8, about 0.0024. That is the file's dimmest step that the encoder writes as light. The map's `scale` multiplies both values, so the share is of the stored step. A dim exposure can draw it black, so a map can pass the near-black line and still show black patches. The separate share names those texels. `--min-radiance` with the venue's calibrated line counts them as near-black.

Each also counts the radiance's texels with a channel that is not finite, such as a NaN or an infinity. Only a half-float page can hold one. Such a texel is neither zero nor near-black, and no warning reads it; [`assets lightmap-report`](../cli/null3d.md#assets-lightmap-report) fails the map for it.

`report.memory` gives the GPU bytes of both levels and the engine memory that the load holds until the upload ends. Its `hostBytes` counts every array that the load makes on the JavaScript heap. These are the payloads, the padding's copies, masks and lists, the resampled direction, the level buffer and the measure's masks. Each counts at the most it can take, so a map with more lit texels takes less.

The format contract is published as `@null3d/baked-light@0.2.8`. Its entry points are `@null3d/baked-light/payload`, `/stats`, `/half-float` and `/placement`. The package has no dependencies and needs no engine.

The engine's public subpaths `@null3d/engine/light-map-stats` and `@null3d/engine/light-map-placement` are unchanged. Its old module files re-export the package, so no existing user import changes. A CDN build needs no new import-map entry, because it rewrites the engine's package imports to relative addresses.

The figures come from `@null3d/baked-light/stats`. The package depends on nothing outside itself, so a Node tool can import it to compute the same figures from the files. Its `lightMapReport` gives the report that a load gives.

The module's `zeroRegions` lists the holes whose texels W1440 counts, each with its texels and span, and gives the hole of each texel. Its `radianceZeros` gives the zero figures that W1440 reads, without the near-black count, which a development load leaves out. Its `lightMapFindings` judges the figures by the loader's rules for W1440, W1441 and W1442. The file contract and its reader are in `@null3d/baked-light/payload`: its `lightMapShape` gives the sizes that the memory figures read.

The module's `sampleRadiance` reads the radiance as the GPU's filter does, and `bilinearTexels` gives the four texels and the weights that the filter blends. Its `sampleDirection`, given the map's encoding, reads a direction as the shader does after the texture's rounding.

These take a texture coordinate. Each has an `At` form, such as `sampleRadianceAt`, that takes a place in texels, where texel `i` spans `i` to `i + 1`. A place on a texel's center reads that texel alone, exactly. A coordinate turned back into texels can land a hair beside the center, so that the filter weighs a neighbor too.

Its `nearBlack` decides whether one decoded value is near-black, at the line `NEAR_BLACK_RADIANCE` or at one that the caller gives.

The module's `radianceDiff` compares two maps' radiance as the engine draws it. It works on the first map's grid, in steps of the sRGB curve at the larger of the two maps' scales. It reads each map's padded level, and only the texels that either file lights compare.

A texel with a channel that is not finite does not compare, and the figures count it for each map. Its `directionDiff` compares two direction files over the texels under lit radiance. It counts the turns past a threshold and the texels that became or stopped being zero.

The payload module holds the reader that the engine's loader uses. Its `readLightMap` reads a metadata file's text and refuses each file that `loadLightMap` refuses, with the same message. Its `readLightMapPayloads` gives the levels that the loader uploads: the padded radiance, and the direction padded and resampled. A tool that reads a map through them sees what the page sees.

The payload module's `payloadAddress` finds a page as the loader does. It reads the page's name as an address from the metadata file's address. So a name may hold folders, a query or escapes, or be a whole address on another site.

`@null3d/baked-light/half-float` holds `toHalfFloat` and `halfToFloat`, for a tool that writes an `rgba16float` page.

```ts
const map = await assets.loadLightMap('/light/hall.json', { uvSet: 1, report: true });
if (map.metadata.proofOnly === true) page.post('banner', 'Proof bake: do not judge the light');
const loaded = map.report?.loaded.direction;
console.log(`${loaded?.zeroUnderLit} zero directions under light`, map.warnings);
```

<details>
<summary>Technical details: what the report costs</summary>

The measure reads each payload once, and a second time for the loaded figures when the load padded or resampled them. It keeps a mask byte for each texel of the radiance file, the loaded radiance, the direction file and the direction level. To find the enclosed holes, it walks the rows in order and keeps lists as long as half a row.

On a 4096 x 4096 `rgb8` map with a 2048 x 2048 direction, the whole measure took about 0.12 s on an Apple M-series Mac that ran other jobs. The load's own padding and resample took about 0.27 s.

The checks and the figures load as a file of their own, about 2.3 KB after Brotli, on the first load that measures its payloads. A load without `report` in a production build, and without `directionCheck: 'error'`, neither downloads nor runs them.

</details>

A model's own materials take a light map in place with [`setMaps`](../api/materials.md#changing-the-maps), so a new bake makes no new material. [`prefab.materialValues`](../api/assets.md#the-materials-of-a-model) tells which materials can take one:

```ts
const hall = await assets.loadGltf('/models/hall.glb');
const map = await assets.loadLightMap('/light/hall.json', { uvSet: 1 });
for (const file of hall.materialValues) {
  // An unlit material takes no light map, and neither does one with a coat or a sheen.
  if (file.unlit || file.values.clearcoat !== undefined) continue;
  for (const material of file.materials)
    material.setMaps({ lightMap: map.texture, lightMapDirection: map.directionTexture });
}
```

A later bake with another `scale` keeps each material's `lightMapIntensity`, as a new material with that map would.

A split light map's metadata, radiance and direction download through the asset loader. Each one reports its bytes to `assets.onProgress`, and the texture reports to the setup's decode and upload counts. A host can therefore keep its loading bar moving through the whole load:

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

The radiance texture is an `rgba8unorm` texture in sRGB, or an `rgba16float` texture in linear light. The `rgb8` file's three color bytes become three channels and an opaque fourth, because the engine has no three-channel texture format. An `rgb8` texture keeps the file's bytes at any `scale`. The sampler decodes each texel to a linear value before it filters, and the shader multiplies the result by the material's light map intensity. The engine writes that intensity into the material's row times the scale, so the light matches a texture of scaled linear values. An `rgba16float` file's values are multiplied by the scale as the texture is made. A directional map is one texture of two mip levels: the radiance at level 0, and the direction at level 1. Level 1 holds half the radiance's sides. The engine makes the texture from data rather than from a file, so the texture memory budget keeps both levels. The weight costs one texture read and a few arithmetic operations for each pixel of a directional map. A plain map pays a branch.

</details>

## The direction's weight

With `lightMapDirection`, the engine weights the light map at each pixel. The weight compares how far the shaded normal faces the stored direction with how far the mesh's own normal faces it. A normal map's relief then brightens where it faces the light of the bake, and darkens where it turns away. A surface without a normal map keeps the light that the bake gave it.

A well-formed bake stores a unit direction in world space. It points from the surface toward the light, and it lies in the surface's own hemisphere. The shader also takes a stored value that breaks these rules:

- A direction below the surface is mirrored into the surface's hemisphere. A stale bake can leave one, and so can a direction that the bake worked out from direct light alone. The relief then takes light from the mirrored side, and the baked light stays.
- A vector shorter than a quarter of unit length leans toward the mesh's normal. A zero texel gives one, and so do two opposing texels that the filter blends. A zero direction therefore lights the surface as light that falls straight onto it.
- Without a normal map, the weight is exactly 1 for every stored value. With a normal map, it lies from 0 to 2. It reaches 0 only where the normal map bends the shaded normal past the surface's plane, away from the light.

The lean uses the mesh's normal, not the shading normal. The shading normal would give `2 / (1 + n·s)`, which brightens every relief valley and inverts the relief.

So a fault in the direction payload does not draw black. It draws relief lit from the wrong side, or flat light where the relief should show. Re-bake the direction whenever the light map's UVs move, and check the direction payload after a repack.

The guard leaves a unit direction in the surface's hemisphere exactly as it is. Three well-formed bakes still reach its other steps:

- **The back face of a double-sided material.** The shader turns the mesh's normal toward the camera there, so a direction baked for the front lies below the back face. The mirror gives the back face the front's light. A weight without the mirror dims it to about a quarter.
- **A grazing direction just under the plane.** Under a low sun, smoothed normals on a low-polygon mesh can put a direction a few degrees under the plane. The mirror lifts it above the plane, which lowers a normal map's highlight there. With the normal map turned 30 degrees, the weight drops 3% at 2 degrees under the plane, 8% at 5.7 and 14% at 10.
- **A short filter blend.** Two texels of nearly opposite directions can blend to a vector shorter than a quarter. It leans a little toward the normal, which softens the relief by a few hundredths.

<details>
<summary>Technical details: the weight, step by step</summary>

The shader reads the direction texel `t` at level 1. `n` is the mesh's unit normal: the triangle's face normal with flat shading. On the back faces of a double-sided material, it faces the camera. `s` is the shaded normal after the normal map. `L` is the light map's light. The steps are in [lit.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lit.wgsl):

```text
d = 2t - 1                      the stored vector, from -1 to 1 on each axis
m = d - 2 min(n·d, 0) n         mirrored into the hemisphere of n
v = m + max(0.25 - |d|, 0) n    leaned toward n when shorter than 0.25
u = v / |v|
weight = (1 + s·u) / (1 + n·u)
L' = L × weight
```

After the mirror, `n·m` is 0 or more. The lean adds a length of 0 or more along `n` too. So `|v|` is never below about 0.18 (0.25/√2), and the division is always defined. The term `n·u` is 0 or more, so the denominator is at least 1, and the weight lies from 0 to 2.

For a unit direction in the surface's hemisphere, `v` equals `d`, and the weight is the ratio of the two half-Lambert terms. A bake tool can write its directions against these steps.

An `rgb8` map holds its direction level as sRGB bytes, so a zero axis reads back as about 0.006 rather than 0. An `rgba16float` map reads an exact 0. Both are short vectors, and both lean to the normal.

</details>

## The bake's contract

A bake meets this page's contract in brightness, not in exact zeros. Every texel that a visible surface can sample encodes light above the black line. The line is about 0.0023 linear, midway between the decodes of sRGB bytes 7 and 8. A texel below it draws black at the venue's light. A venue whose exposure is dimmer can draw the byte-8 step black too. The report counts the texels at or below that step apart, and `--min-radiance` takes the venue's own line.

A material can lift such texels with [`lightMapMinRadiance`](#the-least-light-a-map-draws), in the file's decoded units.

The direction is a unit vector over the whole page that a face can sample. A shorter vector leans toward the mesh's normal, and one below the surface is mirrored into it. A broken direction then shades the relief from another side instead of turning the baked light off. [What the loader checks](#what-the-loader-checks) names the faults that break the contract.

<details>
<summary>Technical details: the tests that hold this contract</summary>

`packages/cli/src/assets/lightmap.test.ts` checks the contract in CI, without Blender:

- The Blender fixture encodes to a payload whose texel matches the analytic light of its point light.
- The display-encoded fixture encodes far too dark, which proves that the reader takes the EXR as linear.
- A conformance test builds a model with a known chart. It traces a direction from one point light, encodes the map with a floor, reports it, and reads it with the loader's own reader. The radiance clears the floor, and the direction follows the surface's normal.

The last test ties the encoder, the report and the loader to one file. A change to any one breaks it.

</details>

## Rough surfaces in baked and live light

A light map draws the same light from every side, because it stores how much light arrives and not how a rough surface spreads it. A live lamp does more: a [rough surface](../api/materials.md#rough-surfaces) sends more of its light back toward the lamp. So plaster, clay or dry stone looks different under the two:

- Seen from the lamp's side, the wall is brighter under the live lamp than under the map.
- Seen from the other side, it is darker.
- The wall sends out the same light in total, so the bake needs no correction. Leave the map's `scale` and the material's `lightMapIntensity` as they are.

The difference is small where the lamp shines straight at the surface, and large where its light grazes it. On a fully rough wall with a lamp 60 degrees to one side, the live light is about one and a half times the map's from the lamp's side, and little more than half of it from the other side. A smooth surface has almost no difference.

To compare a bake with its live lamps, use a material with `roughness: 0` and `specularIntensity: 0`, which leaves this difference out. Others can remain, such as the softness of shadows, bounced light in the bake and the lamps' ranges.

## The least light a map draws

A bake can encode a crevice or an end face at a few sRGB steps. At the venue's light those texels draw black, and the patch looks like a missing light map rather than a dark corner. The material option `lightMapMinRadiance` gives every texel a least radiance:

```ts
for (const file of hall.materialValues) {
  // An unlit material takes no light map, and neither does one with a coat or a sheen.
  if (file.unlit || file.values.clearcoat !== undefined) continue;
  for (const material of file.materials)
    material.set({ lightMapMinRadiance: 0.05 });
}
```

- The value is linear and in the units of the file's decoded radiance. The floor applies to each channel after the file's `scale`, and before `lightMapIntensity` and the direction's weight. A map of another scale therefore keeps the same least radiance.
- The default is 0, which changes no texel. The floor applies only above 0, so a half-float map's small negative texels draw as they do without it.
- A bake should lift its own darkest chart texels. This option is the renderer's guarantee for a map that cannot be baked again.
- The floor comes before the direction's weight, so a normal map still shades the floored light. It changes neither the material's reflection nor the light probe grid's light.
- `debug.probePixel` reports the material's least radiance as `leastRadiance` and the light after it as `flooredRadiance`. Its `radiance` keeps the file's stored light, so a floored texel shows a low `radiance` beside a higher `flooredRadiance`, and the probe does not name near-black radiance for it.

## Metals and baked light

A light map holds diffuse light. It lights a surface's diffuse color, and a metal has none, so a metal takes no light from its light map. It takes the light around it only by reflection: from the scene environment, or from a reflection probe. In a room with no direct light, a metal with `envIntensity: 0` under a light map draws black.

A material's `envIntensity` scales the environment's light and the reflection probes' light alike: their reflections and their diffuse light. It does not scale the light probe grid. So `envIntensity: 0` takes away a surface's reflections, as well as the environment's diffuse light.

A light-mapped surface at `envIntensity: 1` counts its diffuse light twice: once from its light map, and once from the environment or a probe. three.js adds the two as well, and the engine does the same by default. `environmentDiffuse: false` drops the second share and keeps the reflection. The light map then gives the diffuse light alone, and the environment or probe still gives the surface its gloss.

## Indoor metals

Indoors, the sky's environment puts the wrong room in a metal's reflection. A reflection probe that captures the light-mapped room gives the metal the right one:

- Place a probe over the room with [`scene.createReflectionProbe`](../concepts/environment.md#reflection-probes), with its box on the room's walls.
- Keep the metals at `envIntensity: 1`, the default, so they reflect the probe's capture.
- Give every light-mapped surface `environmentDiffuse: false`. It keeps the probe's gloss, and its light map alone gives its diffuse light.
- The option keeps the [screen-space bounce light](../concepts/post-processing.md#screen-space-bounce-light), which is not the environment's. Where the bake holds the room's bounced light, that light adds it a second time. Where the extra light shows, turn it off with `quality.set({ bounceRays: 0 })`. In the baked light demo it changes about 0.1% of the pixels, so the demo keeps it.
- After a new bake, capture the probe again with `probe.capture()`.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, materials, geometry }) => {
  const hall = await assets.loadGltf('/models/hall.glb');
  scene.instantiate(hall);
  const map = await assets.loadLightMap('/light/hall.json', { uvSet: 1 });
  for (const file of hall.materialValues)
    for (const material of file.materials) {
      material.setMaps({ lightMap: map.texture, lightMapDirection: map.directionTexture });
      // The light map holds the room's diffuse light, so the probe adds only its reflection.
      material.set({ environmentDiffuse: false });
    }
  // The probe captures the light-mapped hall, and its box sits on the hall's walls.
  const probe = scene.createReflectionProbe({
    box: { min: [-3, 0, -4], max: [3, 3, 2] },
    position: [0, 1.4, -1.5],
  });
  scene.createMesh({
    mesh: geometry.sphere({ radius: 0.2, widthSegments: 64, heightSegments: 32 }),
    material: materials.standard({ color: '#e0a861', metalness: 1, roughness: 0.3 }),
    position: [0, 1, -2],
  });
  // After a later bake swaps the maps, call probe.capture() so the metal reflects the new light.
  return {};
});
```

`probeReflections` decides whether a surface reads the probes at all. With `false`, a surface in the probe's box reads the environment instead, so a light-mapped wall would reflect the sky. Keep it on for this route. A matte surface that needs no gloss can take `envIntensity: 0` instead, which drops the probe and the environment together.

A probe sees a metal prop too. A capture reads no probes, so the prop reflects only the environment there, and indoors it draws dark. Put the props on a layer that the camera draws and the probe's `layers` leave out. The [baked light demo](https://github.com/null3d-engine/null3d/tree/main/examples/baked-light) lights a brass vase and a steel ball this way.

## Save a grid that the engine baked

[`assets.lightProbeGridFile`](../api/assets.md#baked-light) writes the file of a grid that [`bakeProbes`](../api/environment.md#the-light-probe-grid) made. Send the bytes to your server, or save them from the page. The bake is in [light-probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts), and the writer is in [baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts).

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

## When a light map draws black patches

Start with [`scene.lightingReport()`](../api/scene.md#the-lighting-report). It names each visible mesh that draws black (W1446) and the light paths that reach it. [Light paths](../api/scene.md#light-paths) lists the categories.

Then a black mesh with no path comes from the scene. A black patch on a mesh with a path comes from its light map, its direction or its color.

A black patch that survives a change of scene light, probe grid and direction comes from the light map's texels, not from the scene. Replace the radiance payload with a uniform white map to test this early. When the patch disappears, the engine samples dark texels, and the model's light map coordinates do not agree with the atlas.

| What you see | Cause | Code or figure | Isolate it |
| --- | --- | --- | --- |
| A patch stays black as the scene light changes | Radiance below the black line, or coordinates that sample the unlit space | W1440 for a zero hole; the load report's near-black share | `?view=lightmap` and `?view=lightmap-zero`; `?lightmaps=off`; [`assets lightmap-report`](../cli/null3d.md#assets-lightmap-report) |
| Relief lit from the wrong side, or flat where the relief should show | The stored direction is zero or not a unit vector; a direction below a quarter of unit length leans to the normal and flattens the relief, and one below the surface is mirrored | W1441 for a zero-length direction, W1442 for one that is not a unit vector | `?view=lightmap-direction`; `?lightmap-direction=off` |
| A whole mesh draws black on every surface | No light path reaches it | W1446, with the report's `paths` | `scene.lightingReport()`; `lightingCheck: 'error'` in tests |
| A metal draws black indoors | A light map lights the diffuse lobe alone, and no environment or probe light reaches the metal | W1446 | `?metal-env=on`; a reflection probe at `envIntensity: 1` |
| A light map lands in the wrong place on one mesh | The mesh lacks the map's second set of texture coordinates | W1443 | `scene.lightingReport()`; load the map with `uvSet: 0` when the bake used the first set |
| A lit surface darkens twice under baked light | Shading is painted into the base color map | The texture audit's dark share; no warning code | [`assets texture-audit`](../cli/null3d.md#assets-texture-audit), and its `--fail-dark-share` |

To run the scene's lighting check on the project's page, with no test code, run `bunx @null3d/cli lighting-report`. It opens the page headless, waits for the scene to settle, and fails the run for W1446, W1443 or W1447 ([lighting-report](../cli/null3d.md#lighting-report)).

The most common fault is a triangle whose `TEXCOORD_1` corners have no area, so it samples one texel. `assets.loadGltf` counts those triangles for the nodes that draw a light map, on the glTF worker in a development build, and logs one warning for the load with the node names and counts. Pass `lightMapUvCheck: 'error'` in an asset test to refuse such a file with [E1416](../errors/E1416.md), or `'off'` to skip the check. The check does not find overlapping charts, which need a map of every triangle's place in the atlas.

Padding keeps a near miss around an island's edge from drawing black. It cannot repair a chart that a bake placed wrongly. Re-bake or re-pack the model's light map coordinates.

To find the meshes that sample black, run [`assets lightmap-report`](../cli/null3d.md#assets-lightmap-report) with each of the scene's models. It samples the map where each node reads it, as the GPU does. For each node it gives the share of samples that are exactly zero and the share that are near-black.

To review a re-bake before it reaches a frame, run [`assets lightmap-diff`](../cli/null3d.md#assets-lightmap-diff) with the old map and the new one. It gives each map's sizes and zero share, and the radiance texels that got darker or lighter, with the page's mean change. It also gives the directions that turned, and those that became or stopped being zero.

The repository's light-map inspector page shows a map's radiance and its direction as color-coded vectors, marks the zero-length and downward texels, and reports their counts. Run `bun run dev` and open `/tests/pages/lightmap-inspector.html?map=<metadata file>`. The page is in `tests/pages`, so no production engine bundle carries it.

## What the loader checks

`loadLightProbeGrid` and `loadLightMap` throw [E1434](../errors/E1434.md) for a file whose contents do not agree with its own members. The message names the fault, which is one of these. The checks are in [baked-light.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/baked-light.ts). The faults are:

- a missing or wrong `format` member, or text that is not JSON;
- a `version` outside the window that the file's kind reads, or a version that is not a whole number;
- a `requires` that is not a list of names, or that names a feature that this reader does not know;
- a `kind` other than the one that the call reads;
- text that stops before its JSON is complete, as a cut-short download leaves it;
- a `spacing` of 0 or less, or `counts` outside the grid's limits;
- a `coefficients` payload whose floats are not 12 for each probe in `counts`;
- a `validity` or a `skyVisibility` payload whose floats are not one for each probe, or a value outside 0 to 1;
- a `fixedCoefficients` payload whose floats are not 12 for each probe, a `fixed-bounce` feature without `live-bounce` or without its payload, or a `fixedCoefficients` payload without `fixed-bounce` in `requires`;
- a `width`, a `height` or a direction side outside the texture's limits, or an unknown `encoding`;
- a `scale` that is not a finite number of 0 or more;
- a missing file name, or a payload whose bytes do not match the size that the metadata gives;
- a payload that is not base64.

A download that fails, or a reader that does not load, throws one of the loader errors that [Assets](../api/assets.md#errors) lists.

The loader also raises warnings, which leave the map loaded. Each prints as `null3D <code>: <message>`, which names the map's address, and goes into the map's `warnings`:

- W1440: zero radiance texels in holes that lit texels enclose after the padding. A surface whose coordinates land in such a hole draws no baked light. A hole that no mesh samples does no harm: `bunx @null3d/cli assets lightmap-report --mesh <model>` names the holes that a mesh samples. Zero texels joined to the page's edge are gutter and raise nothing. Gutter that charts close off from every edge counts as a hole when it is wider than the padding can fill, so leave each gutter a path to an edge of the page.
- W1441: zero-length direction texels at the direction level, after the padding and the resample, where the file's radiance is lit. A direction texel counts when any part of a lit radiance texel overlaps it, at any size of either. A direction file of zero-length texels alone raises it too. A surface on such a texel lights as if the light fell straight onto it, and loses the normal map's relief. A zero direction under unlit radiance is valid, since no surface reads light there.
- W1442: texels of the direction file whose length lies more than 2 steps from 127, so they are not unit vectors.
- W1444: a map whose metadata sets `proofOnly: true`. The message starts "proof-only light map; do not judge the venue" and names the map. A bake marks a map so while it checks its pipeline. Any other value of `proofOnly`, such as `"yes"` or `1`, raises nothing.
- W1445: a map whose two levels, with the levels of other light-map loads in progress, need more engine memory than is left under its maximum, or whose levels, with those of other light-map loads in progress and the textures that the engine holds, take more GPU memory than the texture memory budget. The held textures count at the fewest levels that the budget can leave them. The budget drops levels only of a texture from a file, which the page can load again, and keeps every level of a light map or of a texture made from data. A destroyed texture stops counting. The engine core counts the memory that it holds, so the room is what a large request can still take; an engine without a memory maximum, such as one on a single thread, checks the budget alone. The message names the map, the bytes it needs, the limit, and the most that the load's arrays take on the JavaScript heap. These figures leave out what the browser and the device hold besides, such as a driver's copy of an upload.

`bakeProbes` raises one more, W1450, for a bake whose rays met no surface: its grid is empty. It raises it in development builds.

A development build raises W1440, W1441 and W1442, and so does any build for a load with `report: true`. Those checks read every texel, so a production load downloads and runs them only on request. Every build raises W1444 and W1445. They read the metadata alone, before the payloads download, and a proof map or a page past its memory is a fault that a shipped build must show.

`directionCheck` sets what a direction fault does. `'warn'` is the default. `'error'` refuses a map that raises W1441 or W1442 with [E1434](../errors/E1434.md) in every build, and the message names the code, so an asset test can fail on a bad bake. It refuses nothing else: W1440 and the metadata's warnings stay warnings. `'off'` skips the direction checks.

## Limits

- A grid takes at most 256 probes along x, 256 along y and 62 along z.
- A light map's radiance side is at most 4,096 texels, and its direction file's sides are at most 4,096 too. One payload is at most 256 MiB, as every texture file is.
- The grid's texture takes about 32 bytes of GPU memory for each probe. A grid of 24 x 8 x 24 probes takes about 157 KiB.
- A light map's texture takes 4 bytes for each radiance texel from `rgb8`, and 8 from `rgba16float`. A direction adds a quarter as many texels, in the same format. An `rgb8` map's `scale` does not change its format.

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
- The engine reads the renderer and its placement with `needleLightMap` and `needlePlacement` from `@null3d/baked-light/placement`. That module is plain JavaScript that imports nothing, so a Node tool can place the bake as the engine does. The engine re-exports it as `@null3d/engine/light-map-placement`, which keeps that address working.
- A skybox or reflection map that the extension registers is left out, and so is a pointer to a file that is not a texture of the model.

The loader makes a material for each node that places a light map of its own, so each bake lands where the file put it.

## Related pages

- [The light probe grid](../api/environment.md#the-light-probe-grid): `bakeProbes`, `scene.setLightProbeGrid` and the grid's settings.
- [Assets API: baked light](../api/assets.md#baked-light): the loading calls and the file members.
