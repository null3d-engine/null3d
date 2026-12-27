# D-529: Patterns of real lamps as octahedral maps in the light tables

Status: decided and built. `readLampFile` of `@null3d/engine/lamps` reads LM-63 photometric type C files into a pattern for a point light or a flat picture for a spot light's map. The pattern draws on WebGPU, WebGPU's compatibility mode and WebGL2, and a lamp-pattern picture test passes on each path with its shadow on the WebGPU and WebGL2 paths.

Summary: A lamp maker's photometric file becomes a 128 x 128 octahedral map that a point light throws in every direction, read through the light pictures' existing table at binding 3 with one texture read per lit fragment of that lamp. Lights that show one pattern object share one of the 32 places, and a copy from `scene.clone` shares its light's place. The pattern holds the shape alone, 1 at its brightest, while `peak` gives candela and `lumens` the whole output.

## Question

Lamp makers publish how strongly a real lamp shines in each direction as an IES LM-63 file. How does a point light show that pattern on every GPU path, at what cost for a scene with no pattern, and how do lights share one pattern?

## Rule

- The pattern looks the same on WebGPU, WebGPU's compatibility mode and WebGL2, with no seam along any fold of its map.
- A scene that shows no pattern downloads none of the reader's code and adds no texture read to its lights.
- One pattern takes one of the 32 places for light pictures, however many lights show it and however many copies exist.
- The light summed over the sphere agrees with the file's lumens within 2 percent.
- No WebAssembly or JavaScript budget is raised here. The shared branch's core files sit at 103.1 to 103.4 percent of the 510 KB WebGPU and 503 KB WebGL2 budgets before this change, and the change adds its measured growth to the commit.

## Data

| Measure | Result | Source |
| --- | --- | --- |
| Lumens of the picture against the file's lumens | within 2 percent for a round, a narrow and a street lamp | `packages/engine/src/lamps/lamp-file.test.ts` |
| Peak of the picture | above 0.97 and at most 1 for the same lamps | `packages/engine/src/lamps/lamp-file.test.ts` |
| Both sides of each fold | equal to 5 decimal places | `packages/engine/src/lamps/lamp-file.test.ts` |
| Picture memory for one pattern place | 174,760 bytes of half floats over 8 mip levels, 128 x 128 down to 1 x 1, four channels | `halves` in `crates/null3d-render/src/light_tables.rs` and `lightImageHalves` in `packages/engine/src/scene/light-images.ts` |
| Reader data on the page | 262,144 bytes as one Float32Array, 128 x 128 x 4 | `sphere` in `packages/engine/src/lamps/lamp-file.ts` |
| Core WebAssembly after Brotli against 4a657150d7 | threaded WebGPU -97 bytes, threaded WebGL2 -681 bytes, single WebGPU +41 bytes, single WebGL2 -170 bytes; raw grows 15 to 30 bytes. All four remain over the inherited budget at 103.1 to 103.4 percent of 510 KB WebGPU and 503 KB WebGL2 | `bun tools/build-wasm.ts --check-size --base 4a657150d7`, after the base tree built its shaders and pages |
| Picture code after Brotli against 4a657150d7 | `js/page-light-images.js` 572 to 804 bytes (+40.6 percent) and `js/sketch-worker-light-images.js` 586 to 804 bytes (+37.2 percent), both inside the 18.5 KB first-use file budget | `bun tools/build-wasm.ts --check-size --base 4a657150d7` |

## Look

On the `lamp-pattern` picture, WebGPU, compatibility mode and WebGL2 draw the same room. The wall lamp shows two cones and a ring on the wall, with the rings on the ceiling and floor; the two street lamps show their shared pattern with one turned; the spot light shows the wall lamp as a flat picture beside a plain point light. No seam shows on the cones or the rings where the folds of the map meet. On WebGPU and WebGL2 at High, the post casts its shadow across the floor from the shadowed street lamp, so a point light with a pattern keeps its shadows. Compatibility mode runs the Medium preset, which leaves point light shadows off, so its picture has no shadow; the patterns themselves have the same shape. The 8-bit compatibility path moves colors by a few levels, as it does on other light pictures.

## Decision

- **Map.** The pattern is one square layer in the light tables that already hold spot maps and rectangle pictures. The square is an octahedral map of all directions, centred on the light's -Y axis so a lamp without a turn hangs as the file gives it. The file's horizontal angle 0 lies along the light's -Z axis, and the light's own rotation turns the map. The shader tells a pattern from a spot light's picture by the cone cosine, which is below -1 for a point light, and reads only the largest level. Both keep the folds free of seams: the reader puts outer texel centres on the map's edges, and the sampler clamps there.
- **Value.** The pattern is the shape alone, divided by the lamp's peak. `intensity: lamp.peak` in candela gives the file's real level, and a bulb of another output scales as `lamp.peak * lumens / lamp.lumens`. The file's factors apply to both the peak and the grid. The reader uses the third factor in every edition but LM-63-2019, where that field names the file's kind.
- **Sharing.** A pattern object is the key: the scene keeps the lights that show each one, and one of them holds the place. Another light with the same object shares that place through the core's counted holders, and the last light to leave frees it. A picture on one light that takes a new place leaves the others alone; a light that needs a new place when all 32 are taken throws E1501, while shared patterns and copies need none. Plain pixel pictures do not share, because a sketch may change its array between calls.
- **Copies.** `scene.clone` makes each copy share its source's place, for lamp patterns, spot maps and rectangle pictures alike. A picture that the sketch thread has not written yet goes to the copy by a task of its own.
- **Spot lights.** `lamp.cone(angle)` resamples the same file as a flat picture over the cone, up to 1.4 radians, and takes the existing spot map path.
- **Reader.** `readLampFile` sits in its own entry, `@null3d/engine/lamps`, and loads on first use. It accepts every LM-63 edition with photometric type C, and the mirrored angle sets from 0 to 90, 0 to 180 and 90 to 270 degrees. Type A, type B and broken files throw E1452 with the reason.

## Options ruled out

- **A cube map for point lights:** six faces need another layer layout and a sampler per face for a light kind that has none, where the octahedral map fits the existing layer and reuses the cubemap helpers of the reflection probes.
- **One place per light that shows a pattern:** a street of lamps would reach the 32 places at once, and each place costs 174,760 bytes of half floats.
- **Candela in the picture:** the values would leave the half-float range of large lamps and would make a change of intensity resample the picture. The shape alone keeps intensity and color separate.
- **Light patterns in lit fog:** the fog steps sample the light grid, and a pattern there would add a lookup per step for a glow that the cone alone already gives. The docs state that lit fog shows no picture.

## Consequences

`docs/api/lights.md`, its API comment, the mapping and the develop skill's light table describe `readLampFile`, the pattern's axes and the shared places. `tests/pages/sketches/lamp-pattern-sketch.ts` draws a wall lamp, two street lamps with one pattern and a spot light's flat picture in one room on all three paths. `packages/engine/src/lamps/lamp-file.test.ts` and the light tests of the core, renderer and engine check the reader, the axes and the place counts.
