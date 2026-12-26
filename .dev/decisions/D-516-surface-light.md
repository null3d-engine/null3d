# D-516: How stone, plaster and other rough surfaces take light

Status: decided and built.

Summary: A material can let its occlusion map keep direct light out of cracks, with `aoMapDirectIntensity` or `s.occlusionDirect`. The deeper a gap is for its width, the less sun it takes, down to one bounce of light. The default is 0, because many occlusion maps are made for ambient light alone. It reads no other texture and adds no shader build. Every rough surface takes an Oren-Nayar diffuse light that keeps its energy, driven by `roughness`. The shade of indirect light takes the surface's color, so the corners of pale walls stay light and warm.

## Question

Sunlit stone and plaster look smooth and flat in null3D. How should a surface keep its cracks dark in the sun, how should a rough surface spread its light, and what color is the shade in a pale corner?

## Rule

- The better look decides ([hard rule 40](../../AGENTS.md#hard-rules)), at a cost that the frame budget on High can hold.
- A material that does not ask for shade in direct light keeps its direct light whole.
- One formula serves WebGPU, compatibility mode and WebGL2. WebGL2 has no free texture unit, so the formula reads no new map.

## Cracks in direct light

### What an occlusion value says of the sun

The occlusion is the share of the sky that a point sees. Read as a long gap `k` times as deep as it is wide, the middle of its floor sees `1 / sqrt(1 + 4 k²)` of the sky.

| Depth over width | Occlusion at the floor | What the floor sees of the sun |
| --- | --- | --- |
| 0 | 1 | The whole disc |
| 0.25 | 0.89 | The whole disc, except from a sun near the horizon |
| 0.44 | 0.75 | The rule's upper end: the full light |
| 0.5 | 0.71 | The whole disc for most of the day. The gap's sides turn from a low sun by their normals |
| 0.87 | 0.5 | The disc only where the sun stands high or shines along the gap. |
| 1 | 0.45 | The disc for less of the day |
| 1.6 | 0.3 | The rule's lower end: hardly ever the disc |
| 2 | 0.24 | None of the disc. The light has bounced off the gap's upper walls |

How the data was produced: by hand from the formula of the gap.

A hidden floor still gets the light that its lit upper walls send on. Dry stone and mortar send back about a third, so the light ends at 0.3 and not at 0. Without that bounce, the joints of a sunlit wall look like soot.

### Data

Each number is the share of the sun's light that a scanned surface of the island keeps: the mean, and the mean of its darkest tenth. The map is read at an eighth of its width, as the paving a few meters from the camera reads it. `c` is the cosine between the normal and the light.

| Rule | Paving, `c` = 0.8 | Paving, `c` = 0.2 | Rubble wall, `c` = 0.5 |
| --- | --- | --- | --- |
| Uncharted 4, `saturate(c + 2 o² - 1)`, with a floor of `o (1 - c)²` | 0.75, 0.40 | 0.44, 0.35 | 0.47, 0.10 |
| By depth, from 0.42 to 0.64 | 0.97, 0.72 | 0.97, 0.72 | 0.85, 0.31 |
| By depth, from 0.5 to 0.7 | 0.89, 0.42 | 0.89, 0.42 | 0.76, 0.30 |
| By depth, from 0.3 to 0.75 | 0.93, 0.70 | 0.93, 0.70 | 0.84, 0.40 |

How the data was produced: a script that decodes the occlusion of the island's scans and applies each rule to every texel. The rules by depth end at 0.3.

### Decision

The rule by depth, `mix(0.3, 1, smoothstep(0.3, 0.75, o))`.

- **Open tops keep the sun at each hour.** The tops of the paving hold 0.75 to 0.81 in the map. A rule by the light's angle took 40% of a low sun's light from the paved square, tops and all. The map holds no direction, so it cannot say which tops a low sun reaches.
- **Deep cracks stay dark at each hour.** The joints of the paving hold about 0.45 to 0.6, inside the ramp.
- **The ramp is wide.** A steep one, from 0.42 to 0.64, cut the creek's fallen leaves into dark patches with hard edges. Their map holds broad, shallow shade.
- **It is cheaper.** The rule runs once for each surface. A rule by angle runs for each light.
- **The form of Call of Duty: WWII, `saturate(c / sqrt(1 - o))²`, was rejected.** It leaves the cracks of the ground fully lit at midday, and it takes a low sun from flat tops.

The two ends and the bounce are not taste alone. A change of the lower end says that the sun reaches a deeper floor, a change of the upper end that a shallower dip hides it, and a change of the bounce that the walls are paler or darker than stone.

A map whose open surface is much darker than white puts that whole surface in a crack. The island's scanned soil is one: the median of its map is 0.47, against 0.73 to 0.75 for paving and asphalt, and the soil lost a quarter to a third of the midday sun. Such a map needs a scale of its own, and the materials guide says how.

- The shade comes from the surface's own occlusion alone. Ambient occlusion on the screen stays out of it. It holds the shade of shapes that the shadow maps already see.
- The clear coat keeps its full light, since lacquer fills the cracks. The sheen does too, since its fibers stand above the surface. Light that comes through a surface from behind keeps its full strength.
- A material's own lobe gets the light's irradiance with the shade in it, as the base's highlight has.
- With `parallax`, the ray to the sun already shades a joint, and the two shades multiply. The ray sees the sun alone, so the lamps still need the map's shade. The guide says to lower the value where the joints turn too dark.

### The default is 0

Many occlusion maps are dark all over, or hold the shade of a model's large shapes, which the shadow maps draw already. They are made for ambient light alone, and under them the sun and the lamps would turn too dark. A scan's map holds real cracks. The engine cannot tell the two kinds apart, so the author asks for the shade.

- The number is one more value of the material row, in a part that was free, so the row keeps its size. A shader reads it only where an occlusion map draws.
- A custom material names `s.occlusionDirect`. The field is a shader def, not a permutation bit, so only the builds of a material that names it hold the code of the choice. The rule itself is in the direct light that every lit shader shares. The shader files therefore grow by 0.82% on average with Brotli, also for a material that never uses the shade.
- At 0 the share is exactly 1, for each occlusion value.
- The engine's ground and the terrain with maps use 1, since their maps, scanned or made in code, hold the ground's small hollows. The hollows that the code makes go down to 0.3, so their floors keep one bounce of light. An object blended into the ground uses 1 as well, so no seam shows at its foot.

## Rough diffuse light

### Data

The first two columns say how much light a surface of diffuse color 0.7 sends out in all, as a share of a Lambert surface's. They hold the view angle that is farthest from 1. The next columns compare the brightness with Lambert's at roughness 0.9, with the sun and the camera both at 60 degrees from the normal.

| Model | Kept at roughness 0.9 | Kept at roughness 1 | Same side | Opposite sides | Work for each light |
| --- | --- | --- | --- | --- | --- |
| Lambert | 1 | 1 | 1 | 1 | None |
| Oren-Nayar, original | 0.78 | 0.73 | 1.28 | 0.77 | Low |
| Oren-Nayar, Fujii's form | 0.87 | 0.85 | 1.55 | 0.53 | Low |
| EON | 0.96 | 0.95 | 1.59 | 0.57 | Medium: a term for each color channel |
| Burley (Disney) | 1.42 | 1.52 | 1.08 | 1 | Two fifth powers |
| Call of Duty: WWII | 0.88 | 1.13 | 1.18 | 0.55 | Several powers |
| Chosen form | 0.99 | 0.99 | 1.59 | 0.61 | Low: no power, and no term for each color |

How the data was produced: a script that sums each formula over the hemisphere of light directions, for view angles from 0 to 89 degrees.

### Decision

The chosen form is Fujii's Oren-Nayar with EON's idea of an energy term, taken at the surface's own color.

- **It keeps the energy.** A surface sends out as much light in all as a Lambert surface of its color, within 1%. Over all heights of the sun, a white surface of roughness 1 sends out 0.993 to 1.004 of it. Without the energy term, the lowest share is 0.85. The figures are integrals of the shader's formula over all view directions, computed apart from the engine. The ambient, baked and bounced light then need no change. Lit and shaded parts keep their balance.
- **It is on for every material.** Natural light is the engine's default, and a rough surface that spreads light as a smooth one does looks like plastic. The tilt of the facets comes from `roughness`, by the slope of the GGX surface that shapes the highlight. So one number describes the whole surface, and no scene has to ask for the look.
- **It is cheap.** EON also darkens and deepens the color, because light is lost at each bounce between facets. That costs a division for each color channel. A photographed or painted color already holds that loss, so the engine leaves it out.
- **Burley was rejected.** It adds light at grazing angles, and a rough wall then glows at its edge.
- **The Call of Duty: WWII fit was rejected.** It loses light at grazing angles on surfaces of middle roughness.

### What it does to a scene

The mean brightness of the whole picture, as red, green and blue levels of 255. Every picture is 1600 x 900 on WebGPU with the High preset.

| Scene | Sun | Lambert | Rough light |
| --- | --- | --- | --- |
| Island, church square, Golden | Behind the camera | 132, 99, 66 | 136, 103, 68 |
| Island, lane, Golden | Behind the camera | 122, 92, 65 | 125, 94, 66 |
| Island, church square, Midday | Behind the camera | 126, 118, 100 | 128, 120, 102 |
| Island, square toward the sea, Midday | In front of the camera | 135, 131, 123 | 131, 127, 120 |
| Creek, mossy rock, Midday | High | 81, 80, 57 | 82, 81, 57 |
| Creek, mossy rock, Golden | Low, from the side | 84, 70, 33 | 85, 71, 33 |
| Creek, stream, Midday | In front of the camera | 130, 133, 128 | 129, 132, 127 |
| Terrain, cliff, mid-afternoon | Behind the camera | 78, 79, 74 | 85, 84, 76 |
| Terrain, lake shore, mid-afternoon | In front of the camera | 91, 99, 100 | 87, 97, 99 |

How the data was produced: each view was drawn with and without the rough light, at the same moment of the scene, and the levels of all pixels were averaged. No scene turned too bright, so none needed another exposure.

Area lights keep Lambert's law. Their light comes from many directions at once, which evens the effect out, and the integral has no closed form for this model.

## Warm corners

### Data

The occlusion of a cream wall whose diffuse color is 0.8, 0.7, 0.55, at an occlusion of 0.5:

| Form | Red | Green | Blue |
| --- | --- | --- | --- |
| Plain occlusion | 0.5 | 0.5 | 0.5 |
| Jimenez, Wu, Pesce and Jarabo | 0.81 | 0.77 | 0.70 |

How the data was produced: by hand from the published fit.

### Decision

The published fit. It was made for this occlusion model, from path-traced corners, and it needs three multiply-adds for each color channel. An occlusion of 0 or 1 stays as it is, and a black surface keeps its occlusion.

Screen-space bounce light already holds the light of nearby walls. Its share of the pixel therefore keeps the plain occlusion, so no bounce counts twice. Reflections keep their own occlusion.

## Consequences

- `crack_light` in `lighting.wgsl` gives the share, and `PbrMaterial` holds it for every light.
- Pictures of ground, of terrain with maps, and of materials that ask for the shade change.
- `bounced_occlusion` in `lighting.wgsl` holds the occlusion for each color channel. Light that passes through a leaf, a sheen and a coat keep the plain occlusion.
- Pictures with ambient occlusion, or with an occlusion map, change in the corners of pale surfaces.
- `rough_diffuse` in `lighting.wgsl` holds the diffuse factor, and both precisions call it.
- Each picture of a rough surface in direct light changes.
- Rough surfaces in direct light look a little different from three.js, whose default is Lambert's law. The porting guide and skill say so. Four parity scenes take wider limits for it, and [the image test guide](../image-tests.md#parity-with-threejs) gives their figures.
- Light maps keep Lambert's law. A plain map does not store where its light came from, and the formula needs that direction. Under a live lamp the same rough wall is brighter from the lamp's side and darker from the other side, and it sends out the same light in total, so a map needs no steady correction. A map with a direction could apply the formula to that direction. That choice was not taken: the direction is one mean over all lamps and bounces, so the result would be wrong where several lamps light a wall, and maps with and without a direction would shade the same wall in two ways. `lightmap-contract.spec.ts` compares the two on a smooth quad, and holds the difference of a rough one from three sides. The baked light guide says so too.
- The materials guide has a section on cracks in direct light. The custom material guide, the porting guides and the skills say the same.
