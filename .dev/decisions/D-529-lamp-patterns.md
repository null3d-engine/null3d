# D-529: Patterns of real lamps as octahedral maps in the light tables

Status: decided and built. `readLampFile` of `@null3d/engine/lamps` reads LM-63 photometric type C files into a pattern for a point light or a flat picture for a spot light's map. The pattern draws on WebGPU, WebGPU's compatibility mode and WebGL2, where the picture test `lamp-pattern` shows it.

Summary: A lamp maker's photometric file becomes a 128 x 128 octahedral map that a point light throws in every direction, read through the light pictures' existing table at binding 3 with one texture read per lit fragment of that lamp. Lights that show one pattern object share one of the 32 places, and a copy from `scene.clone` shares its light's place. The pattern holds the shape alone, 1 at its brightest, while `peak` gives candela and `lumens` the whole output.

## Question

Lamp makers publish how strongly a real lamp shines in each direction as an IES LM-63 file. How does a point light show that pattern on every GPU path, at what cost for a scene with no pattern, and how do lights share one pattern?

## Rule

- The pattern looks the same on WebGPU, WebGPU's compatibility mode and WebGL2, with no seam along any fold of its map.
- A scene that shows no pattern downloads none of the reader's code and adds no texture read to its lights.
- One pattern takes one of the 32 places for light pictures, however many lights show it and however many copies exist.
- The light summed over the sphere agrees with the file's lumens within 2 percent.
- The code fits the size budgets of [D-510](D-510-core-budget-503-kb.md) and [D-14](D-14-js-budget.md) as they are.
- Code that works out a lamp's light on the CPU multiplies it by the share that `patternToward` gives along each direction. That share is the value the shaders read in the same direction, for the same map, axes and filter.

## Data

| Measure | Result | Source |
| --- | --- | --- |
| Lumens of the picture against the file's lumens | within 2 percent for a round, a narrow and a street lamp | `packages/engine/src/lamps/lamp-file.test.ts` |
| Peak of the picture | above 0.97 and at most 1 for the same lamps | `packages/engine/src/lamps/lamp-file.test.ts` |
| The value on the CPU against the file's own strength | within 0.01 of the peak in 825 directions, for lights that hang, turn and tip | `packages/engine/src/scene/light-pattern.test.ts` |
| The value on the CPU against the drawn light | 0.6% apart on average on WebGL2 and compatibility mode and 0.7% on WebGPU, at about 1,510 places on a floor under a tipped and turned lamp. An 8-bit picture rounds by about as much | The floor drawn with the pattern over the floor drawn without it, without tone mapping, on the software GPU |
| Both sides of each fold | equal to 5 decimal places | `packages/engine/src/lamps/lamp-file.test.ts` |
| Picture memory for one pattern place | 174,760 bytes of half floats over 8 mip levels, 128 x 128 down to 1 x 1, four channels | `halves` in `crates/null3d-render/src/light_tables.rs` and `lightImageHalves` in `packages/engine/src/scene/light-images.ts` |
| Reader data on the page | 262,144 bytes as one Float32Array, 128 x 128 x 4 | `sphere` in `packages/engine/src/lamps/lamp-file.ts` |
| Core WebAssembly after Brotli at this tip, against its budget | threaded WebGPU 579,940 of 580,608 bytes, threaded WebGL2 567,659 of 568,320, single WebGPU 578,809, single WebGL2 567,432: from 99.7% to 99.9% of its budget | `bun run build`, `target/size-report.json` |
| Picture code after Brotli, which loads on first use | `js/page-light-images.js` 572 to 913 bytes and `js/sketch-worker-light-images.js` 586 to 904 bytes, 4.1% and 4.0% of their 22 KB budget | the same build |

## Look

On the `lamp-pattern` picture, WebGPU, compatibility mode and WebGL2 draw the same room. The wall lamp shows two cones and a ring on the wall, with the rings on the ceiling and floor. The two street lamps show their shared pattern with one turned. The spot light shows the wall lamp as a flat picture beside a plain point light. No seam shows on the cones or the rings where the folds of the map meet.

The street lamp throws more light to one side and out over the road, so no turn and no mirror maps its pattern onto itself. A wrong axis then moves its light in the picture. A pattern that is the same on both sides hides such a fault. The lamps are bright and the test's limit is tight, because in a dark room a mirrored pattern moves no pixel past the default threshold.

On WebGPU and WebGL2 at High, the post casts its shadows across the floor from the two street lamps, so a point light with a pattern keeps its shadows. Compatibility mode runs the Medium preset, which leaves point light shadows off, so its picture has no shadow. It also draws no bounce light, so its ceiling is a little darker.

The room is hard on the [bounce light](D-284-screen-space-bounce-light.md): its narrow bright cones lie beside dark surfaces seen at a low angle. A denoise that drops the taps of such a surface shows rows of bright dots, two pixels wide, on the floor and the ceiling. On the software GPU's WebGL2, in this room with weaker lamps, such a denoise gives 150 of these pixels with the lamps' shadows on, and the same 150 with them off. The denoise that the engine has gives none there on any path, and a Mac's GPU draws none either: with the street lamps' shadows off only the post's shadow changes, and with bounce rays set to 0 the picture has no dot. Lamps about five times dimmer leave none too. So a dot in this picture points at the bounce light, and neither at the pattern nor at the lamps' shadows.

The lanterns of Creek and Island show a pattern too (`examples/lib/lantern-light.ts`). Their base puts a soft shade on the ground right under them, and their roof lets the light fade up a wall. The roof's edge is soft on purpose. Island's houses have an upper floor from about 3 m to 6 m, and their lanterns' light stands 2.9 m high and 2.5 m out from the wall. The wall 4.85 m up then gets 70% of the lantern's full light, and its top 39%. An edge that ends at 126 degrees gives both places 8%, the share that still goes over the roof. The software GPU drew Creek's garden at night with and without the pattern: the lantern's surroundings keep their look, and the highest leaves are a little darker. It drew a house front with Island's lamps, since a whole Island frame at night takes it more than nine minutes.

## Cost

- A lit pixel reads one texel, with linear filtering, for each lamp with a pattern whose range reaches it. It is the read that a spot light's map makes. A pixel that only other lamps reach reads nothing.
- The cost is the same on Low, Medium, High and Ultra, because no preset changes a pattern. A scene pays less by the count and the range of its lamps.
- Island's 32 street and wall lamps show one lantern pattern at night, so they take one place. Its pool of lamps and their range are the same on every preset. By day the lamps are off and cost nothing. Creek's stone lanterns show the same pattern at dawn, at dusk and at night.
- No timing on a real GPU exists for these figures. They count reads, and are not a frame rate.

## Decision

- **Map.** The pattern is one square layer in the light tables that already hold spot maps and rectangle pictures. The square is an octahedral map of all directions, centred on the light's -Y axis so a lamp without a turn hangs as the file gives it. The file's horizontal angle 0 lies along the light's -Z axis, and the light's own rotation turns the map. The shader tells a pattern from a spot light's picture by the cone cosine, which is below -1 for a point light, and reads only the largest level. Both keep the folds free of seams: the reader puts outer texel centres on the map's edges, and the sampler clamps there.
- **Value.** The pattern is the shape alone, divided by the lamp's peak. `intensity: lamp.peak` in candela gives the file's real level, and a bulb of another output scales as `lamp.peak * lumens / lamp.lumens`. The file's factors apply to both the peak and the grid. The reader uses the third factor in every edition but LM-63-2019, where that field names the file's kind.
- **Sharing.** Each picture has a key, and the scene keeps the lights that show each key. A light that asks for a key which another light shows shares that light's place through the core's counted holders. The last light to leave frees the place. A lamp's pattern object is its own key, so every light with the same object shares. Any other picture gets a new key with each `setMap` or `setImage`, because a sketch may change its array between calls. A new picture on one light takes another place and leaves the others alone. A light that needs a new place when all 32 are taken reports E1501.
- **Copies.** `scene.clone` hands the key on, so a copy shares its source's place, for lamp patterns, spot maps and rectangle pictures alike. A picture is written after its module loads, so a sketch often copies a light before that. Whichever of these lights comes first then writes the picture, and the others share its place. A copy of a light that waits for a new picture waits for it too, and does not hold the old one's place. A texture that is destroyed before that reports E1112.
- **Shadows.** The shadow tiles of a point light take no direction from its pattern, so a lamp that swings does not draw its six tiles again.
- **Spot lights.** `lamp.cone(angle)` resamples the same file as a flat picture over the cone, up to 1.4 radians, and takes the existing spot map path.
- **On the CPU.** `patternOf` in `scene/light-pattern.ts` gives the pattern that a light shows, or null for one that shines evenly, and `patternToward` gives the color share that the pattern throws along any direction, with the shader's map, axes and filter. The shader's side is `lamp_pattern` in `lib/lights.wgsl`. Both helpers are internal to the engine and are not exported from `@null3d/engine`. Light that is worked out on the CPU multiplies the light's color by this share. Without it, `intensity: lamp.peak` reads as that strength in every direction, and a narrow lamp gives far too much light.
- **Reader.** `readLampFile` sits in its own entry, `@null3d/engine/lamps`, so only a sketch that imports it downloads it. It accepts every LM-63 edition with photometric type C, and the mirrored angle sets from 0 to 90, 0 to 180 and 90 to 270 degrees. Type A, type B and broken files throw E1452 with the reason.

## Options ruled out

- **A cube map for point lights:** six faces need another layer layout and a sampler per face for a light kind that has none, where the octahedral map fits the existing layer and reuses the cubemap helpers of the reflection probes.
- **One place per light that shows a pattern:** a street of lamps would reach the 32 places at once, and each place costs 174,760 bytes of half floats.
- **Candela in the picture:** the values would leave the half-float range of large lamps and would make a change of intensity resample the picture. The shape alone keeps intensity and color separate.
- **Light patterns in lit fog:** the fog steps sample the light grid, and a pattern there would add a lookup per step for a glow that the cone alone already gives. The docs state that lit fog shows no picture.

## Consequences

`docs/api/lights.md`, its API comment, the mapping and the develop skill's light table describe `readLampFile`, the pattern's axes and the shared places. `tests/pages/sketches/lamp-pattern-sketch.ts` draws a wall lamp, two street lamps with one pattern and a spot light's flat picture in one room on all three paths. `packages/engine/src/lamps/lamp-file.test.ts` and the light tests of the core, renderer and engine check the reader, the axes and the place counts. `packages/engine/src/scene/light-pattern.test.ts` compares the CPU's value with the file's own strength in every direction, for lights that hang, turn and tip.
