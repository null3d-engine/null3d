# D-516: How stone, plaster and other rough surfaces take light

Status: decided and built.

Summary: A material can let its occlusion map keep direct light out of cracks, with `aoMapDirectIntensity` or `s.occlusionDirect`. The deeper a gap is for its width, the less sun it takes, down to one bounce of light. The default is 0, because many occlusion maps are made for ambient light alone. It reads no other texture and adds no shader build.

## Question

Sunlit stone looks flat in null3D. How should a surface keep its cracks dark in the sun, and with what formula?

## Rule

- The better look decides ([hard rule 40](../../AGENTS.md#hard-rules)), at a cost that the frame budget on High can hold.
- A material that does not ask for the shade draws the same pixels as an engine without it.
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
- A custom material names `s.occlusionDirect`. The field is a shader def, not a permutation bit, so a material that does not name it keeps its text.
- At 0 the share is exactly 1, for each occlusion value.
- The engine's ground and the terrain with maps use 1, since their maps, scanned or made in code, hold the ground's small hollows. The hollows that the code makes go down to 0.3, so their floors keep one bounce of light. An object blended into the ground uses 1 as well, so no seam shows at its foot.

## Consequences

- `crack_light` in `lighting.wgsl` gives the share, and `PbrMaterial` holds it for every light.
- Pictures of ground, of terrain with maps, and of materials that ask for the shade change.
- The materials guide has a section on cracks in direct light. The custom material guide, the porting guides and the skills say the same.
