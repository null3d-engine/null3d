# D-501: Full material maps for the terrain

Status: decided by the terrain helper, for the owner's review. Built: the material, the maps made in code, the demo and the tests. Not drawn: a comparison picture with three-read hex tiling. Not measured: phones.

Summary: A terrain given `maps` draws with a second material whose layers each carry a color, a height, a normal, a roughness and an occlusion, packed in two texture arrays, so a layer costs two reads. Shifted reads hide the repeat, a wider tile keeps relief on far slopes, wide patches vary the color, and a height band or a function wets the ground. A terrain without `maps` keeps its own smaller shader and its cost. At 1600 x 900 on an Apple M5 Max, full maps add 0.6 to 0.7 ms of GPU time at High on WebGPU, and 0.25 to 0.4 ms at Low, where the material reads its maps fewer times.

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

GPU time per frame that full maps add over color maps, in ms at 1600 x 900, with variation, wetness, side mapping and the far tile all on. The machine is an Apple M5 Max with headless Chrome for Testing 156. The camera stands on the beach of the test ground, or high above it, where slopes show several layers at once.

| Path and preset | From the beach | From high above |
| --- | --- | --- |
| WebGPU, High | 0.57 | 0.74 |
| WebGPU, Low | 0.25 | 0.37 |
| Compatibility, High | 0.15 | 0.46 |
| Compatibility, Low | 0.16 | 0.34 |
| WebGL2, High | 0.70 | 0.82 |
| WebGL2, Low | 0.31 | 0.56 |

How the data was produced: `NULL3D_COST_TRIAL=1 NULL3D_TERRAIN_MAPS_COST=1 NULL3D_PRODUCTION_PAGES=skip bun run test:browser -- terrain-maps-cost.spec.ts --workers=1`. The test draws 3200 x 1800 pixels without waiting for the display, in eight turns of half a second for each side. It takes the least turn of each side and divides the difference by four. The machine was not quiet: the one-minute load ran from 65 down to 40, and other work shared the GPU, which can only lengthen a turn. The pages came from the dev server.

A page that waits for a 60 Hz display reads more. With so little to do, the GPU slows its clock, and an earlier run of this kind read 1.1 ms more at High and 1.0 ms more at Low for the same work. The clock can also differ between the sides, and one such run read the full maps as the faster side.

Four layers of 512 texels hold about 11 MB with mipmaps. Making one layer in code took 50 to 115 ms in the sketch worker.

Each part of the feature moves the test picture: normals, roughness and occlusion by 40 per cent of its pixels, variation by 62, wetness by 35, side mapping by 10, the hidden repeat by 55 and the far tile by 12 (`tests/image/terrain-shading.spec.ts`, WebGPU; the other two paths are within three points).

### What Low and Medium leave out

The preset's savings are two bits of a uniform that the material already had, so they add no pipeline, and a preset change during play takes effect at the next `update`. Each candidate was timed alone at Low, from high above, at 3200 x 1800 pixels. The full reads cost 2.2 ms over color maps there.

| Saving | Cost left |
| --- | --- |
| None | 2.2 ms |
| No hidden repeat at all | 1.4 ms |
| One mip level for both maps in place of sharper reads at a slant | 1.8 ms |
| Layers with little weight dropped | 1.9 ms |
| Narrower joins between shifts | 1.9 ms |
| Narrower hand-over to the far tile | 2.0 ms |
| One read of the patch noise in place of two | 2.0 ms |
| Faces mapped from fewer sides | 2.1 ms |

Those runs differ from each other by up to 0.1 ms, so the last three gains are near the noise. Medium takes the two narrower bands. Low takes everything in the table, except that the main layer still hides its repeat, because a grid shows at once on a wide beach.

In a run of the two versions side by side, at the same 3200 x 1800 pixels, Low's savings took the added cost from 1.9 to 1.3 ms from high above and from 1.5 to 1.1 ms on the beach. Hiding the repeat only near the camera saved nothing more, so it is not in. The wet band and the variation stay on every preset.

## Look

The full maps look better. With the demo's `?maps=plain`, the same valley shows flat green slopes and blurred rock. With full maps the beach shows stones, the shore shines, and the far mountains keep their ridges. Beside High, Low shows softer pebbles in the middle distance and no edges between its layers.

## Decision

A second material that `maps` turns on, options A for the packing and the repeat, slopes in world space, and `farTile` for distance.

## Consequences

- `@null3d/terrain` exports `terrainMaps`. `createTerrain` takes `maps`, `variation` and `wetness`, and a layer takes `normalStrength`, `hideRepeat`, `farTile`, `variation` and `porosity`. A layer's `map` is optional when `maps` is given.
- `terrainTextures` is unchanged. `terrainMaps` is the function that makes matching normals and roughness, since its result is two arrays and not four textures.
- Both materials move their blocks with the same vertex function. A unit test holds the two copies equal, because a WGSL file of a package cannot import another.
- Both ground materials draw the upper side only. A sun's shadow map holds the faces that turn away from the sun, and a surface that draws both sides goes in whole, so sunlit ground would stripe itself with its own shadow. A camera under the ground looks through it, and sees the skirts.
- Ground that faces the sun casts no shadow on what lies under it. A floor 10 m below flat ground is sunlit, crossed by the shadows of the skirts, where both sides kept it dark. The docs and `.dev/gaps.md` state it, with a casting mesh over the room as the way around it.
- On a sharp bank a mesh face can lean away from the sun while the baked normal still faces it. The face then stands in its own shade and shows as a dark triangle. Any edge that is narrow beside the spacing of the height samples can show it. The Water demo had it on its far bank with a height every 2 meters, where 13 of 230 faces in view leaned up to 6 degrees away. More blocks of mesh over the same heights showed more triangles. A denser height field cured that view: the demo now takes `resolution: 512`, a height for each meter. With both sides drawn, that whole bank was falsely dark.
- The splat map's weights count as shares of their sum, so Low, which drops small shares, always keeps the largest one.
- An image is read through a WebGL2 texture. A 2D canvas multiplies color by alpha, and an image with its height in alpha lost its color in the hollows.
- With the sun 8 to 10 degrees high, thin slivers of false light show on some far folds that lie in a mountain's shadow. The double-sided ground had them at the same places. In one view of 1600 x 900 pixels, 185 pixels were lit before and 432 with the upper side alone. The cause lies in the engine's shadow filter, so the add-on does not hide them.
- The docs page, the skills, the three.js mapping, the demo, and the references `terrain-maps`, `terrain-maps-low`, `terrain-maps-own` and `demo-terrain`.
