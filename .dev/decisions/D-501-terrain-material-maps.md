# D-501: Full material maps for the terrain

Status: decided by the terrain helper, for the owner's review. Built: the material, the maps made in code, the demo and the tests. Not drawn: a comparison picture with three-read hex tiling. Not measured: phones.

Summary: A terrain given `maps` draws with a second material whose layers each carry a color, a height, a normal, a roughness and an occlusion, packed in two texture arrays, so a layer costs two reads. Shifted reads hide the repeat, a wider tile keeps relief on far slopes, wide patches vary the color, and a height band or a function wets the ground. A terrain without `maps` keeps its own smaller shader, its look and its cost. At 1600 x 900 on an Apple M5 Max it adds about 1.1 ms of GPU time at High and 0.9 ms at Low on WebGPU.

## Question

A terrain layer had one color map with a height, a tile size and one roughness number ([D-152](D-152-terrain.md)). Close ground looked flat, hills read as one color, and tiled maps showed a grid. How does a layer carry a full set of maps within a material's six textures, what hides the repeat, how does the ground vary and get wet, and what does it cost?

## Rule

- The better look wins (AGENTS.md, hard rule 40), at one look on WebGPU, compatibility mode and WebGL2.
- A terrain that uses none of this draws as before, at the same cost.
- A pixel pays only for the layers and the sides that it shows.

## Options

### Where the maps live

| Option | Verdict |
| --- | --- |
| A: two texture arrays, color with height, and normal x and y with roughness and occlusion | Chosen: two reads and two slots for any number of layers |
| B: separate textures for each layer | Rejected: four layers need 12 or more, and a material takes six |
| C: more uniforms and switches in the existing material | Rejected: every terrain would load and compile the larger shader |

All the layers of an array share one size, so `terrainMaps` scales images to one `size` and asks for it with raw bytes.

### How the normals blend

Each normal becomes a slope in world space, and the slopes add with the layers' weights. The sum then tilts the ground's own normal along its surface. This is the surface gradient method (Mikkelsen, 2020). It needs no tangents and holds for a map laid from above or from a side. Blending unit normals in one tangent frame is wrong on a side-mapped cliff, where each side has a frame of its own.

### What hides the repeat

| Option | Reads for each map | Verdict |
| --- | --- | --- |
| A: slow noise walks through steps, and each step reads the map from a shifted place | one, and two where steps meet | Chosen |
| B: hex tiling (Mikkelsen, 2022) | three | Rejected on cost and on direction: it turns each hexagon, so sand ripples and rock strata would change direction. It was not drawn here |
| C: a second read at another scale, everywhere | two | Rejected as the way to hide the repeat: the near grid stays visible. Kept for far slopes, below |

The shifts never turn the map. The higher texel wins at a join, so the join follows the stones and keeps the map's contrast. The noise's patches must be about a tile wide. Pictures with patches three times wider still showed a grid.

### What keeps far slopes from going smooth

A map's detail averages out where a repeat covers few pixels, and a distant mountain then looks like clay. `farTile` names a wider tile for a layer. It takes over between 128 and 32 pixels for each repeat, and only that range reads both. It is an option of the layer, off by default, because gravel at a wide tile reads as boulders.

### Wet ground

Wet ground darkens mostly in brightness. A power applied to each color channel turned sand orange, so the hue takes 30 per cent of the effect. Roughness goes to the wet value, relief flattens by 60 per cent, and low texels get wet first. A band by height costs no read. A function of the place is baked in the blue channel of the baked-normal map, so it costs no read of its own either.

## Data

GPU time per frame at 1600 x 900, medians of four turns of two seconds for each side, in headless Chrome for Testing 156 on an Apple M5 Max at 60 Hz. The camera stands on the beach of the test ground, so terrain fills most of the frame. "Maps" is full maps with the repeat hidden; "all" adds variation, wetness and the far tile.

| Path and preset | Color maps | Maps | Color maps | All |
| --- | --- | --- | --- | --- |
| WebGPU, High | 4.82 ms | 5.88 ms | 4.90 ms | 6.03 ms |
| WebGPU, Low | 1.85 ms | 2.80 ms | 1.93 ms | 2.89 ms |
| Compatibility, High | 2.71 ms | 3.92 ms | 2.74 ms | 3.97 ms |
| Compatibility, Low | 1.93 ms | 2.83 ms | 1.93 ms | 2.92 ms |
| WebGL2, Low | 2.14 ms | 3.28 ms | 2.14 ms | 3.35 ms |

How the data was produced: `NULL3D_COST_TRIAL=1 NULL3D_TERRAIN_MAPS_COST=1 bun run test:browser -- terrain-maps-cost.spec.ts --workers=1`. The machine was not quiet: the one-minute load ran from 25 to 70. The pages came from the dev server, whose shaders are those of a production build.

The GPU changes its clock with its load, which can turn a comparison round. An earlier run at WebGPU High read the full maps as 1.2 ms faster, while the shadow passes, equal on both sides, read 1.4 times slower on the color maps' turns. In the run of the table those passes agree within one per cent at WebGPU High, so its 1.06 and 1.11 ms stand. The other rows have no pass times to check the clock with. WebGL2 at High read 12.0 ms for color maps and 6.6 to 8.3 ms for full maps, which no work explains, so it is left out.

Four layers of 512 texels hold about 11 MB with mipmaps. Making one layer in code took 50 to 115 ms in the sketch worker.

Each part of the feature moves the test picture: normals, roughness and occlusion by 40 per cent of its pixels, variation by 62, wetness by 35, side mapping by 10, the hidden repeat by 55 and the far tile by 12 (`tests/image/terrain-shading.spec.ts`, WebGPU; the other two paths are within three points).

## Look

The full maps look better. With the demo's `?maps=plain`, the same valley shows flat green slopes and blurred rock. With full maps the beach shows stones, the shore shines, and the far mountains keep their ridges.

## Decision

A second material that `maps` turns on, options A for the packing and the repeat, slopes in world space, and `farTile` for distance.

## Consequences

- `@null3d/terrain` exports `terrainMaps`. `createTerrain` takes `maps`, `variation` and `wetness`, and a layer takes `normalStrength`, `hideRepeat`, `farTile`, `variation` and `porosity`. A layer's `map` is optional when `maps` is given.
- `terrainTextures` is unchanged. `terrainMaps` is the function that makes matching normals and roughness, since its result is two arrays and not four textures.
- Both materials move their blocks with the same vertex function. A unit test holds the two copies equal, because a WGSL file of a package cannot import another.
- Both ground materials draw the upper side only. A sun's shadow map holds the faces that turn away from the sun, and a surface that draws both sides goes in whole, so sunlit ground would stripe itself with its own shadow. A camera under the ground looks through it.
- With the sun 8 to 10 degrees high, thin slivers of light show on some far folds.
- The docs page, the skills, the three.js mapping, the demo, and the references `terrain-maps`, `terrain-maps-own` and `demo-terrain`.
