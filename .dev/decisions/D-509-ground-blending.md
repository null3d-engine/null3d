# D-509: Objects that blend into the ground

Status: decided by the terrain helper, for the owner's review. Built: the picture, the material, the shader library module, `terrain.ground()` and the tests. Not measured: phones.

Summary: A rock, a wall or a root wears the ground's own tiled maps near its foot. A small picture of the ground gives it the height, the layers and the tint. The band follows the distance to the ground, takes the ground's light at the contact, and climbs 0.18 m by default. It lives in the entry point `@null3d/engine/ground` and takes all six textures of a custom material.

## Question

A hard line runs around the foot of a rock, a wall or a trunk. It makes the object look placed by hand. How does an object take on the ground at its foot, with what data, and within which limits of a material?

## Rule

- The better look wins (AGENTS.md, hard rule 40), at one look on WebGPU, compatibility mode and WebGL2.
- A page that does not use the feature loads none of it.
- The engine does not import an add-on, so any ground can take part.

## Options

### What the object wears

| Option | Verdict |
| --- | --- |
| A: a baked color picture of the ground | Rejected: from two meters away it is a flat band of paint, since a texel covers many centimeters |
| B: the ground's own tiled maps, with a small picture for height, layers and tint | Chosen: the grass on the stone is as sharp as the grass beside it |
| C: a cache of the ground around the camera, drawn in each frame | Rejected: a pass and memory in every frame, for ground that holds still |

`groundPicture` throws without the maps, so option A cannot happen by mistake.

### How the maps lie on a steep side

| Option | Verdict |
| --- | --- |
| A: from above | Rejected: grass stretches into lines |
| B: unfolded along the object's normal | Rejected: the maps slide where the normal turns, and stripe an undercut |
| C: from the side that faces, by the height above the ground | Chosen: no stretch, and the map continues from the ground at the contact |

### How the band is lit

A steep face catches a low sun that the ground does not. With the object's own normal, the band then shows as a bright yellow edge. So the band takes the ground's normal at the contact, and the object's at its top. The relief of its maps turns in the same way.

### Where the code lives

| Option | Verdict |
| --- | --- |
| A: a new add-on package | Rejected: Creek, Island and custom materials all need it, and it is small |
| B: an option of the standard material | Rejected: every scene would carry the larger shader |
| C: an entry point of the engine, with the calls in the shader library | Chosen: nothing loads without the import, and a custom material uses the same calls |

## The six textures

The picture takes two and the ground's two arrays take two. The object brings a color map, and either a normal map or a packed map of normal, roughness and occlusion. An object with three maps packs two of them. Its metalness map falls away. A material that shares the ground's arrays adds the picture's two textures only.

The third strongest layer at a place does not show on the object, which bounds the reads.

## Data

The test page is `tests/pages/sketches/grounded-sketch.ts`, and `tests/image/grounded.spec.ts` checks it on each path.

| Measure | Without the blend | With it | Device and browser |
| --- | --- | --- | --- |
| Brightness of the foot against the ground in front of it, low sun | 1.72 to 1.74 | 1.13 to 1.14 | Apple M5 Max, Chrome for Testing, all three paths |
| Pixels that change in the rows above every foot | | 0 | The same |
| GPU time of the close view, WebGPU | 1.69 ms | 1.80 ms, 0.14 ms more in paired turns | The same, load 41 to 44 |
| GPU time of the close view, WebGL2 | 3.95 ms | 4.19 ms, 0.18 ms more in paired turns | The same |
| Sampling 256 x 256 places of a terrain | | 8 ms, and 22 ms with patches and water | The same, load 72 |

The GPU times compare the blend with the standard material on the same shapes, at 1600 x 900 and the High preset. WebGL2 was asked for High and ran at Medium, which the engine chose. The turns were half a second each, eight for each side.

How the data was produced: the first two rows come from `bunx playwright test grounded.spec.ts --project=chrome-real-gpu` in `tests`. The timings came from a page and a script that are not kept.

## Consequences

- `terrain.ground()` gives a terrain's exact heights, layers and tint in the shape that `groundPicture` takes.
- The picture is made once in the sketch's worker. Ground that changes needs a new picture.
- A wide terrain takes one picture for each place that the camera visits.
- The ground's hidden repeats and its far tile do not show on the object.
