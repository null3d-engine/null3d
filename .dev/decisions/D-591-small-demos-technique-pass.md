# D-591: The small demos' technique pass, and the Ultra hero tile on the software GPU

Status: decided and built.

Summary: The small demos show the techniques that the second AAA pass brought: tinted shadows in the
translucency demo, haze in the sky's color, local mist in the light shafts, wet surfaces and puddle
rings with soft lamps, stains, gloss films and surface masks, and ember lights in the fire. The Ultra
hero test draws the 4,096-texel hero tile whole on the software GPU at Low, with the page's shadow
memory raised to 72 MiB, and in compatibility mode at Medium, raised to 96 MiB, and the two new
demos draw within the default 60 s wait.

## Question

Which of the techniques that the engine now offers does each small demo show, and how does the
software GPU's picture of `demo-hero-shadow-ultra` still test the Ultra hero shadow at its own tile
size?

## Rule

- A small demo shows the new technique that its own subject calls for, at the place where the
  visitor sees it, and keeps its existing feature first.
- No demo raises a time or test limit. A demo that needs less work on the software GPU asks for a
  lower preset there with `swiftShaderSwitches`, or draws less scenery at Low.
- A page raises a fixed limit only on purpose, named in its options. A test picture that must show a
  chain larger than the preset's memory holds raises that one limit for that one page.

## Data

### The techniques and their demos

| Technique | Demo | Setting |
| --- | --- | --- |
| Tinted shadows (`shadowTransmission`) | Translucency: the leaves, the coral petals and the paper lantern cast shadows in the colors of the light they let through | Leaf `shadowTransmission` equals its `diffuseTransmissionColor`, the petals `#ffa060` and the paper `#ff9c4a` |
| Fog in the sky's color | Water, Ocean, Terrain, Plants in wind, Time of day, Impostors, Levels of detail, Animated characters, Hero shadow, Relief maps, Morph targets | `scene.setFog` without `color`: the haze takes the sky's color by direction under the physical sky, and one color of the sky at Low |
| Local mist (`volumes`) | Light shafts: two boxes of thicker air along the path, `[8, 3, 14]` m and `[9, 3.4, 16]` m, at densities 0.02 and 0.018 with noise 0.55 and 0.6 | `volumes` in `scene.setFog`, drawn by the volumetric fog that the demo already sets |
| Wet roads and walls, puddle rings | Rain: the weather add-on's wet asphalt with rain at 1 and puddles at coverage 0.62, and the front walls wet by `wet.apply` | `createWetGround` and `wet.apply(wall, { porosity: 0.65, roughness: 0.24 })` |
| Wet ground and stones | Positional sound: the storm soaks the scanned moor and its standing stones | `wetness: { amount: 0.85, porosity: 0.75, roughness: 0.18 }` on the ground, and `{ amount: 0.8, porosity: 0.65, roughness: 0.16 }` on the stone |
| Soft lamps | Projected decals: the street lamps cast shadows with soft edges; the fire helper: a fire that casts shadows has soft edges, and the temple's braziers cast theirs. High's atlas holds 16 tiles and a point light takes 6, so at High two of the four lamps or braziers get tiles; all four draw theirs at Ultra, and none at Low or Medium, where point light shadows are off | `castShadows: true, shadow: { angularSize: 0.07 }` on the lamps, and on the fire's light |
| Stains, gloss films and grime | Projected decals: damp stains sink into the plaster and gloss it, grime only darkens it, and two gloss films lie around the puddles | Decal `mode: 'stain'` for the sill stains, `'multiply'` for the grime, and `'gloss'` with roughness 0.12 for the sheen |
| Surface masks | Relief maps: the brickwork and the sandstone caps weather by a mask made in code, with dirt in the mortar, wear on the brick edges and moss on the caps | `surfaceMasks` with moss, dirt and wear; the brick mask has occlusion, curvature, porosity and lowness, and so does the stone mask |
| Particle lights | Particles: the campfire's smoke is lit by the scene, and the embers carry point lights | `lit: true` on the smoke, already set; `lights: { count: 3, intensity: 2, range: 4 }` on the embers |
| Capsule shadows | Animated characters: the Knight carries one capsule that darkens the ambient light at its feet on the snow | `scene.setCapsuleShadows` each frame with the Knight's place: radius 0.4 m, from 0.4 m to 1.9 m above the snow, its 2.31 m height |

The wet and the dry shading of the rain demo and the sound demo use standard `wetness`, whose
porosity and roughness now come from the engine's wetness rules. The scanned surface helper takes
`wetness` and passes it to `materials.shader`, which the engine applies to the surface after its
function returns.

### The Ultra hero tile's shadow memory

`demo-hero-shadow-ultra` asks for `?heroTile=4096`. The engine's shadow memory limit is 16 MiB at
Low, 72 MiB at Medium and 256 MiB at High. A hero tile is a layer of the shadow atlas at 4 bytes a
texel, so a 4,096-texel tile takes 64 MiB, and Low's two cascades of 1,024 texels take 4 MiB.

| Run of `demo-hero-shadow-ultra` | Preset | Shadow memory limit | Maps drawn | Hero tile |
| --- | --- | --- | --- | --- |
| Real GPU | Ultra | none | 4 cascades of 4,096 texels and the hero tile | 4,096 |
| Real GPU, compatibility mode, before | Medium | 72 MiB | Halved until they fit: the hero tile is halved to 2,048, the demo's own picture | 2,048 |
| Real GPU, compatibility mode, now | Medium | 96 MiB, raised by the page | Medium's 3 cascades of 2,048 texels and the hero tile; 88 MiB in all | 4,096 |
| Software GPU, before | Low | 16 MiB | Halved until they fit: the hero tile is halved to 1,024 | 1,024, the same as `demo-hero-shadow-tile-1024` |
| Software GPU, now | Low | 72 MiB, raised by the page | Low's 2 cascades of 1,024 texels and the hero tile; 68 MiB in all | 4,096 |

The image page takes `?shadowMemoryMiB=<MiB>`, which it passes as `raiseLimits.shadowMemoryMiB` to
`createEngine`. A raised limit holds on each preset whose own is lower, so it changes nothing at
Ultra, whose own limit is none. The test names 96 MiB on every tier: compatibility mode runs Medium
at most, whose own 72 MiB would halve the 4,096-texel hero tile to 2,048 and repeat the demo's own
picture, and 96 MiB holds the 88 MiB that the tile and Medium's three cascades take. The
SwiftShader switches name 72 MiB instead, Medium's own limit in D-553's table, which holds the
68 MiB the maps take with 4 MiB to spare. The hero-shadow scene has no spot or point lights, so its
atlas is the hero's one layer of 64 MiB.

### Time limits and Low

- `light-grid` and `real-light` take the default 60 s wait, in place of the 120 s they first set.
  `light-grid` draws at Low on the software GPU (`swiftShaderSwitches: ['preset=low']`), where the
  probe grid still lights the shade, since every preset draws probe grids.
- `terrain` leaves out its shrubs and flowers at Low, which is the preset the software GPU and
  phones draw. The demo's setup on a software GPU took 8 s in place of 19 s. Its phone start is not
  measured, so the demo claims no start for it.
- Every demo that main holds keeps main's `timeoutSeconds`. An earlier commit on the branch raised
  some of them and then returned each one to at most main's figure, so no demo's limit is above
  main's now: `light-grid` and `real-light` are the only entries without a main figure, and both
  take the 60 s default.
- The other demos that draw a lighter preset on the software GPU, and the reasons, are in D-592.

## Look

Every technique here adds to what a visitor sees and none is optional. Tinted shadows color the
shade under the translucent garden; the haze takes the sky's color so the far land meets it without
a gray band; the mist boxes sit in the shafts among the trunks; the wet street reflects the lamps
and rings in the rain; the soft lamp shadows loosen with distance; damp stains gloss the plaster
while grime keeps the stone matte; the brick mask wears the edges and darkens the mortar; and the
embers light the stones they pass. The software GPU's pictures keep each demo's technique at the
lighter preset that D-592 lists: Low for most, and Medium without MSAA for the hero shadow and the
light shafts, with the Ultra test's hero tile whole.

## Consequences

- The picture references of every demo that changed are redrawn on a Mac with an Apple GPU; the
  SwiftShader references are drawn and accepted from CI's run, and no device draws these demos.
- The recorded shader word list and the pipeline lists are recorded again on the final demos, since
  the new materials and lights add words.
- D-592 records the lighter presets that fifteen small demos draw on SwiftShader.
- The start of each changed demo, the frame rate at High, and the phone start of the terrain demo are
  measured by the coordinator's runs.
