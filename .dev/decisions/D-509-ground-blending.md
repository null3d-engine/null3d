# D-509: Objects that blend into the ground

Status: decided and built. The owner approved objects blended into the ground as one of the AAA look features. The picture, the material, the shader library module, `terrain.ground()` and the tests are in place. Not measured: phones.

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

A turned normal faces a light that shines from behind the object, so the band also needs the shade of the ground.

| Option | Verdict |
| --- | --- |
| A: the shadow at the object's own point | Rejected: the side away from the sun glowed, because the object's shadow map holds that point itself |
| B: turn the normal only on faces that look toward the sun | Rejected: in a high sun a bright shelf stood above a dark strip where a stone curves inward |
| C: the shadow of the ground straight below | Rejected without a build: under a bulge that ground is always dark |
| D: the shadow of the ground just outside the object | Chosen: the foot and the grass beside it are light and dark together, from every side |

For D, `ground_beside` gives the way from the point to that ground. The more the face leans, the farther out it reaches. The sun's lookup already took such a point, `Surface.shadowOffset`. Lamps did not, so the engine gained `Surface.lampOffset`. It moves the place that point, spot and area lights light. Only a material whose WGSL names it gets the code, by the rule of [D-304](D-304-sky-normal-and-occlusion-once.md).

With the sun near the top of the sky, the thin shadow under a stone's corner climbed the foot as one dark patch. So the point moves farther out as the sun climbs above about 45 degrees.

A lamp's shadow starts a few centimeters behind its object, so a lamp's light always comes from the farther point. Nearer, compatibility mode and WebGL2 showed a bright strip on the dark side. The lookup at a moved point also takes the shading normal, not the object's face. With the face, the coarser shadow maps of those two paths left the foot 2.2 times as bright as the ground.

A shadow map holds the faces that look away from the light. With a lamp behind an object, those faces end exactly where the object meets the ground, and the bias lets a thin line of light in there. So `groundedMaterial` casts both faces by default, and the caller's own `shadowSide` wins. The faces toward the lamp then shade that line. The price is that each shadow map also fills the pixels of those faces, with the same draws and vertices. Sinking the object deeper did not remove the line.

Both faces matter for the sun too. On wide ground the shadow maps turn coarse, and one texel covers much of the foot. With one face cast, the whole foot then glowed inside the object's own shadow. The sun's lookup keeps the object's face, not the shading normal that the lamps take. With the shading normal, the lit patch at the outer edge of a round foot grew several times wider, and the foot still glowed with one face cast.

Both faces alone gave a saw-tooth edge between light and shade. A normal map lights triangles that face away from the light, and those then lie in their own shadow. A finer mesh did not help: balls of 64, 128 and 256 parts around all showed it. So the engine gained `Surface.faceShade`. It fades each light that casts shadows by the mesh's own normal, and on smooth, even shapes it reaches zero before the first such triangle. The material sets it above the band and takes it back to zero on the foot. Only a material whose WGSL names it gets the code, by the same rule.

| Way to remove the teeth | Verdict |
| --- | --- |
| A: cast one face, and darken the foot where the object's own normal looks away from the light | Rejected: the bright line under a lamp came back, and an uneven stone got a dark band at the contact on its sunny sides |
| B: cast both faces, and fade the object's own light before the edge of its lit side | Chosen: no teeth, no line and a dark foot, for the sun and for lamps |

The fade ends where the mesh's normal stands about 12 degrees inside the light's edge. A wider fade darkened the whole stone in a low sun.

These limits stay:

- A thin dark line can stay under a high sun. It is the last strip of the object's real shadow on the ground.
- With `shadowSide: 'auto'`, the foot of an object with the sun behind it glows on wide ground.
- A sculpted stone of few triangles, with hollows in its shape, can show large dark triangles on its lit side. The fade does not cure it. Creek's three boulders have 1,500 triangles each. Dark pixels against one face cast: 2.15% without the fade, 2.17% with it. Triangles that face away there still have a smooth normal that faces the sun by more than the fade's width. `shadowSide: 'auto'` cures it and brings back the light at the foot.
- A finer mesh should help such a stone, but only balls support that. After the fade, 2% to 3% of the lit surface of a ball of 10 by 7 parts still faces away, and 0.4% to 0.6% of a ball of 20 by 12.
- The fade darkens a flat top in a very low sun: 23% at 5 degrees, and 0 to 3% at 15 degrees. `shadowSide: 'auto'` does not turn it off, since the material always sets it.
- With a lamp behind a round object and to one side, on every path, a bright spot can stay on the foot at the object's outer edge. On a ball it covers about a fifth of the width.
- In compatibility mode, the sun can light small slivers of the shaded foot. On wide ground they cover 2.9% of the test stone's foot, and the test holds that share under 3.5%. The two other paths show none.
- In compatibility mode, a thin lit line can run under a single open sheet with the sun behind it. The two other paths show a few lit specks there.
- With a lamp behind the test stone, the foot is 1.27 to 1.38 times as bright as the ground beside it.
- The place on the ground's maps comes from a 32-bit world position. At 1,000 km from the origin, the grass on the foot breaks into blocks, also in large-world mode. At 100 km it does not.
- Contact shading darkens the ground at the foot on WebGPU and WebGL2, with and without the blend.
- An object that casts a shadow and does not receive one keeps a bright foot on its dark side.

### Where the code lives

| Option | Verdict |
| --- | --- |
| A: a new add-on package | Rejected: Creek, Island and custom materials all need it, and it is small |
| B: an option of the standard material | Rejected: every scene would carry the larger shader |
| C: an entry point of the engine, with the calls in the shader library | Chosen: nothing loads without the import, and a custom material uses the same calls |

## The six textures

The picture takes two and the ground's two arrays take two. The object brings a color map, and either a normal map or a packed map of normal, roughness and occlusion. An object with three maps packs two of them. Its metalness map falls away. A material that shares the ground's arrays adds the picture's two textures only.

The picture's first texture has two layers. The first holds the height in a coarse and a fine part, with the slopes. The second holds the layers' weights and the wetness. One half float for the height made the band jump in steps of 6 to 12 cm on ground with a tall range. The coarse part is a multiple of 4 m, and the fine part is exact to a millimeter. The material blends the four nearest texels itself, since a filter may round the coarse part.

The third strongest layer at a place does not show on the object, which bounds the reads.

## Data

The test page is `tests/pages/sketches/grounded-sketch.ts`, and `tests/image/grounded.spec.ts` checks it on each path.

| Measure | Without the blend | With it | Device and browser |
| --- | --- | --- | --- |
| Brightness of the foot against the ground in front of it, low sun | 1.72 to 1.74 | 1.13 to 1.14 | Apple M5 Max, Chrome for Testing, all three paths |
| Brightness of the foot against the ground beside it, from three sides, in a low sun, a high sun and under a lamp | | 0.90 to 1.38 | The same |
| The line under a stone with a lamp behind it, against the ground beside it | | 3.23 to 3.31 with one face cast, 2.14 to 2.19 with both | The same |
| Brightness of the foot against the ground beside it, on ground 1,024 m wide with the sun behind the stone | | 1.87 to 2.18 with one face cast, 0.51 to 0.70 with both | The same |
| Rows of a ball with a normal map that show a hard edge of light, both faces cast | 17% to 21% in a low sun and 73% to 77% under a lamp without the fade | 0 | The same |
| Pixels that change in the rows above every foot | | 0 | The same |
| GPU time of the close view, WebGPU | 1.69 ms | 1.80 ms, 0.14 ms more in paired turns | The same, load 41 to 44 |
| GPU time of the close view, WebGL2 | 3.95 ms | 4.19 ms, 0.18 ms more in paired turns | The same |
| Sampling 256 x 256 places of a terrain | | 8 ms, and 22 ms with patches and water | The same, load 72 |

The GPU times compare the blend with the standard material on the same shapes, at 1600 x 900 and the High preset. WebGL2 was asked for High and ran at Medium, which the engine chose. The turns were half a second each, eight for each side.

How the data was produced: the first six rows come from `bunx playwright test grounded.spec.ts --project=chrome-real-gpu` in `tests`. The timings came from a page and a script that are not kept.

## Consequences

- `terrain.ground()` gives a terrain's heights, layers and tint in the shape that `groundPicture` takes.
- The picture is made once in the sketch's worker. Ground that changes needs a new picture.
- A wide terrain takes one picture for each place that the camera visits.
- The ground's hidden repeats and its far tile do not show on the object.
