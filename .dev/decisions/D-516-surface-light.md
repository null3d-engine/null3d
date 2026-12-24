# D-516: How stone, plaster and other rough surfaces take light

Status: decided and built.

Summary: The occlusion map keeps direct light out of cracks, by the cosine test of Uncharted 4, which fades where the light runs almost along the surface. It adds no texture read and no material option.

## Question

Sunlit stone looks flat in null3D. How should a surface keep its cracks dark in the sun, and with what formula?

## Rule

- The better look decides ([hard rule 40](../../AGENTS.md#hard-rules)), at a cost that the frame budget on High can hold.
- A surface without an occlusion map draws the same pixels as before.
- One formula serves WebGPU, compatibility mode and WebGL2. WebGL2 has no free texture unit, so the formula reads no new map.

## Cracks in direct light

### Data

Each factor multiplies the light of one lamp. `c` is the cosine between the normal and the light, and `o` is the occlusion.

| Measure | Uncharted 4: `saturate(c + 2 o² - 1)` | Call of Duty: WWII: `saturate(c / sqrt(1 - o))²` |
| --- | --- | --- |
| Factor at `o` = 1 | 1 | 1, with a guard against a divide by zero |
| Factor at `o` = 0.5, light straight above | 0.5 | 1 |
| Factor at `o` = 0.5, light at 60 degrees from the normal | 0 | 0.5 |
| Factor at `o` = 0.8, light at 60 degrees from the normal | 0.78 | 1 |
| Work for each surface | One multiply and one add | A square root and a divide |
| Work for each light | One add and one multiply | Two multiplies |

How the data was produced: by hand from the two formulas.

### Decision

The form of Uncharted 4, with a floor for a low light. At midday the sun stands high, and the other form then leaves every crack in the ground fully lit. That is the fault that this work corrects.

Both forms take nearly all of a low sun from a surface whose map is only a little dark. On the island's paved square, the patches of the setting sun disappeared. So the factor never falls below `o (1 - c)²`:

| Factor at `o` = 0.68 | `c` = 0.05 | 0.15 | 0.3 | 0.5 | 1 |
| --- | --- | --- | --- | --- | --- |
| Without the floor | 0 | 0.07 | 0.22 | 0.42 | 0.92 |
| With the floor | 0.61 | 0.49 | 0.33 | 0.42 | 0.92 |

As the sun climbs from 5 to 25 degrees over paving whose map runs from 0.4 to 0.95, the light on it grows by nearly even steps of 0.013 to 0.017 of the sun's full strength for each 2 degrees. A stronger floor, `saturate(4 o²) saturate(1.5 - 2 c)`, keeps more of a low sun. It also gives a half-open crack nine tenths of the light at `c` = 0.3, where this one gives a quarter. The noon sun meets walls and trunks at that angle, so their cracks would fill with light.

How the data was produced: by calculation from the formulas.

The floor times the cosine stays under 0.15 of the light, so a deep crack still reads as dark. For `o` = 0.5 the lit crack holds between 0.05 and 0.08 of the light over most of that range, so no bright ring shows where the light turns low.

- The shade comes from the surface's own occlusion alone. Ambient occlusion on the screen stays out of it. It holds the shade of shapes that the shadow maps already see.
- A surface with `occlusionByMinimum` set takes no shade in direct light, for the same reason.
- The clear coat keeps its full light, since lacquer fills the cracks. Light that comes through a surface from behind keeps its full strength too.

### Look

On the island's paved square at midday, the joints between the setts are dark and the tops stay bright, where the paving was one flat gray. At golden hour the long streaks of low sun on the paving are softer, and they still show. Pits in the limestone of the fountain and joints in the walls show at both hours.

## Consequences

- `crack_light` in `lighting.wgsl` gives the factor, and `PbrMaterial` holds the openness for every light.
- Each picture with an occlusion map and a direct light changes.
- The materials guide has a section on cracks in direct light. The custom material guide, the porting guides and the skills say the same.
