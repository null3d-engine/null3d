# D-518: Cleaner shade behind thin things

Status: decided and built.

Summary: Ambient occlusion counts the sectors of the sky that depth samples hide, with each sample
a slab as deep as `thickness`, 0.1 by default. A post or a leaf hides only the sky behind its own
depth, so the wall far behind it keeps its light. In 171 calculated cases the error to the exact
shade falls from 0.049 to 0.042, and 127 of 171 come closer to the exact shade, against 117 for
the trial's first version. On a Mac's GPU, beside a post 0.2 m before a wall, the wall keeps 0.92
of its light where it kept 0.66. The engine change builds the bitmask of D-280.

## Question

How should the engine's ambient occlusion find the sky that nearby surfaces hide, so that a thin
object casts no dark band on the wall far behind it, and the shade near a floor or a jamb stays
close to the exact sky visibility?

## Rule

- The better look decides ([hard rule 40](../../AGENTS.md#hard-rules)).
- [D-280](D-280-bitmask-ambient-occlusion.md) adopts a fragment-shader bitmask search at half or
  quarter size. It reads the depth as often as the old search and needs no storage texture.
- The search's cost stays at or below the old search's on a Mac's GPU.

## What changed

- The horizon step treats each depth sample as a slab that extends the set `thickness` behind the
  sample's surface, along the view. It cuts the sky over a point into 32 sectors of equal light in
  each slice and counts the sectors that no slab hides.
- A span's fade runs from its front face's distance to its back face's. Each sector hides by a
  share of eighths that a hash of the sector and the texel picks. The denoise's 5 x 5 texels
  average the share.
- Where a span's arc is wide, its fade follows the straight line through its two ends. A floor
  seen at a low angle then stays occluded up to where its distance passes the radius, rather than
  fading at a constant rate across the arc.
- Three samples in a row on one straight surface count as one surface. The bend test compares the
  turn's sine with its constant, so samples on a steep line, such as a floor seen along its
  length, join as they do on a flat one.
- The thickness default is 0.1 m. The Rust default held it already, and the wasm post defaults now
  do too; the trial had changed only the Rust default, so its drawn figures used 1 m.

## Data

The calculator is a copy of the search over exact box scenes, with the hit points found by ray
casting and the exact shade found by 6400 rays over the hemisphere with the same distance fade.
The 171 cases cover 57 scenes at radius 0.25, 0.5 and 0.7: creases between floors and walls at two
camera tilts, corners, a table, a shelf, a door and its jamb, posts before a wall, a railing, a
board and a leaf. A case is closer or farther when its error to the exact shade moves by more than
0.02 of the light, against the old search.

| Search | Closer | Same | Farther | Mean error |
| --- | --- | --- | --- | --- |
| Old search, three.js GTAO | - | - | - | 0.129 |
| Trial, thin slabs with joined samples | 117 | 33 | 21 | 0.049 |
| This change | 127 | 36 | 8 | 0.042 |

The share of the light that a surface keeps, from exact, old, trial and this change, at radius
0.25:

| Case | Exact | Old | Trial | This change |
| --- | --- | --- | --- | --- |
| Wall 0.03 m above a floor, camera down 11 degrees | 0.62 | 0.61 | 0.73 | 0.60 |
| Wall 0.1 m above a floor, camera down 11 degrees | 0.86 | 0.85 | 0.94 | 0.83 |
| Door face 5 cm from its jamb | 0.69 | 0.74 | 0.79 | 0.68 |
| Post 0.2 m before a wall, 0.04 m aside | 0.95 | 0.62 | 0.97 | 0.92 |
| Railing floor behind | 0.96 | 0.76 | 0.92 | 0.85 |

The wall just above a floor at a grazing camera, at radius 0.25. The camera looks down 11 degrees
for the 0.03 m gap and 2.9 degrees for the 0.01 m gap.

| Case | Exact | Old | Trial | This change |
| --- | --- | --- | --- | --- |
| Wall 0.01 m above a floor, camera down 2.9 degrees | 0.54 | 0.54 | 0.84 | 0.52 |
| Wall 0.01 m above a floor, camera down 5.7 degrees | 0.54 | 0.54 | 0.76 | 0.53 |
| Wall 0.03 m above a floor, camera down 11 degrees | 0.62 | 0.61 | 0.73 | 0.60 |

Drawn on a Mac's GPU through the image test page at half size, on WebGPU, compatibility mode and
WebGL2. Each tier agrees with the others within 0.005.

| Scene | Old | This change | Exact |
| --- | --- | --- | --- |
| Wall above a floor, 0.03 m gap, orthographic, camera down 11 degrees | 0.611 | 0.597 | 0.62 |
| Wall above a floor, 0.1 m gap, orthographic, camera down 11 degrees | 0.844 | 0.831 | 0.86 |
| Wall above a floor, 0.01 m gap, orthographic, camera down 5.7 degrees | 0.539 | 0.528 | 0.54 |
| Post 0.2 m before a wall, wall 2 cm beside its screen edge | 0.66 | 0.92 | 0.96 |
| Post 0.3 m before a wall, wall 2 cm beside its screen edge | 0.78 | 1.00 | 1.00 |
| Post 0.1 m before a wall, wall 2 cm beside its screen edge | 0.80 | 0.75 | 0.84 |

How the data was produced: `sim.ts` and `evalv.ts` run the calculator in about two seconds;
`ao-flat-sketch.ts` and `ao-posts-sketch.ts` draw the GPU figures through `bun run --cwd tests test`.
The picked boxes stand on a floor larger than the search's reach, so no edge of the scene falls in
it. The GPU reads the wall inside seven pixels of the picture's middle or of the post's projected
edge. The exact column of the posts holds the exact shade at the wall point under that pixel.

## Look

Pictures of a railing, a row of columns, a cafe table and chair, and grass, from close up before a
wall, on WebGPU, compatibility mode and WebGL2. The old search draws a dark band on the wall behind
each railing bar, each column and each blade of grass, and darkens the fronts of the railing and
of the table. The new search leaves those walls clean where the objects stand beyond the slab's
depth, keeps the contact shade where the legs and rails meet the floor, and darkens the wall just
behind the table's back edge, which stands 0.125 m from the wall. The pictures are in
`tests/pages/sketches/ao-clean-sketch.ts` under `?scene=rail`, `columns`, `cafe` and `grass`.

The far cases get worse:

- A wall under an eave, seen from below, keeps 0.84 against the exact 0.69 at radius 0.5, where
  the old search kept 0.79. No depth sample lies between the wall and the eave's first sample, so
  the search misses the eave's foot. The old search's 1 m thickness let the eave's depth count.
- A floor under a shelf 0.15 m above it, at radius 0.7, keeps 0.51 against the exact 0.29. The
  shelf is barely beyond the slab's depth from the floor's samples.
- A post 0.1 m before a wall darkens the wall 2 cm aside a little more than the old search does:
  0.75 against 0.80, and the exact 0.84. The post's slab spans the 0.06 m gap behind its front.
- Grass narrower than a texel casts a soft shade on the open ground around it, about 5 to 12
  levels of 255 over several texels. The old search left that ground flat. The shade follows the
  blades' real extent; a blade 5 cm tall hides up to 45 degrees of the sky from ground beside it.
  The sharp dots that a false normal left are unchanged in count.
- A thick field of tall blades darkens the ground by 0.35, where the old search darkened it by
  0.42. Both figures lie below the exact shade of a dense field.
- The large sphere's floor contact darkens by 0.13 with the wide settings, where it darkened by
  0.12 and three.js's `GTAOPass` darkens by 0.14.

## Decision

The engine adopts the bitmask search with joined samples and the dithered fade, and `thickness`
keeps its name as the slab's depth, at 0.1 by default.

- It removes the dark halos behind thin objects, which is the fault D-280 adopted it for.
- It stays close to the exact shade in 163 of the 171 calculated cases, within 0.02.
- It reads the depth the same number of times as the old search. The fade's per-sector hash runs
  only over sectors whose fade is partial; full and empty sectors take masks.
- The three.js `GTAOPass` parity scenes retire. The look now differs on purpose wherever a thin
  object stands before a wall. The porting pages say so.

The trial's version without the fade ramp, the line fade and the length bend stays rejected: it
lightens the wall just above a floor at a low angle by 0.1 and more.

## Consequences

- `ao.wgsl` holds the slab search, the joined samples and the hash-dithered fade. The denoise and
  the opaque pass's read stay as they were, at the 5 x 5 texels D-280 kept.
- The settings' meanings shift: `thickness` is the slab's depth, and `distanceFalloff` sets how
  much of the radius a sample's fade spans. `radius`, `distanceExponent`, `scale`, `samples` and
  `intensity` keep their roles. The API reference, the concepts page, the three.js porting page and
  the porting skill change with it.
- The wasm post defaults carry a thickness of 0.1.
- `tests/image/ao-shade.spec.ts` adds tests for posts before a wall and a wall above a floor at a
  low camera angle. The blades, contact and parity checks take the new look's figures.
- The `ao-*` image test references and the ambient occlusion settings' pictures change, as D-280
  expected.
