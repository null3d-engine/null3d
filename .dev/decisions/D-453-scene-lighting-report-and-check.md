# D-453: The scene's lighting report and lighting check

Status: decided and built. `scene.lightingReport()`, the inspector's `lighting` call, the sketch
option `lightingCheck`, the raiser of W1443 and W1446, and E1439 are in the engine. Task: none.

Summary: The report reads the engine core's material rows and the scene's own records, so every
build gives the whole report. The check applies its rules when the setup ends and after each
change. On an Apple M3 Max, a frame with no change costs about 4 ns. A check after a change costs
60 µs for 1,000 meshes, and 250 µs for 10,000.

## Question

A props page lost its metal reflections, and a prop drew black, and nothing named either fault
before a person saw the frame. A venue's own test listed each mesh's light paths in application
code. How does the engine list them for every project, and when does it warn or fail on its own?

## Rule

- A test that runs on a production build gets the whole report, never an empty list.
- One copy of the data. The report reads each value where the engine keeps it, so it cannot drift
  from what draws.
- A frame with no change pays nothing. A frame allocates nothing unless the check warns.
- A release build pays only for what it asks for.
- A warning and an error name the mesh, its material and the cause, and say how to fix it.

## Data

| Measure | Figure | Run |
| --- | --- | --- |
| The check in a frame with no change | 0.004 µs | A |
| The check after a change, 1,000 meshes | 60 to 61 µs | A |
| The check after a change, 10,000 meshes | 237 to 258 µs | A |
| The report, 1,000 meshes | 333 to 351 µs | A |
| The report, 10,000 meshes | 1.6 ms | A |
| The lighting module alone, minified | 8,431 bytes, 3,323 after Brotli | B |
| `js/page-sketch-runner.js` after Brotli | 77.6 KB at the base, 80.5 KB with the change | C |

How the data was produced:

- Run A: a scratch script over the fake core of the unit tests (`lighting-scenario.ts`), with
  Bun 1.4.4 on an Apple M3 Max. The scene holds an environment, a directional light and the
  meshes. The meshes use four materials in turn: a light-mapped dielectric, a light-mapped metal,
  a plain dielectric and an unlit material. The check runs with `'error'` and finds no fault, so
  it reads every mesh.
- A change in run A hides or shows one mesh. Each figure is the median of 50 rounds, or of 10 for
  the report. A run with `__NULL3D_DEV__=false` and one with `true` gave the same figures.
- Run B: `bun build` of `scene/lighting.ts` with `--minify`, and Brotli from `node:zlib`.
- Run C: `bun run build` at the base, `bdf87933f`, and with the change.

## Look

The report and the check read state and draw nothing, so no picture changes.

## Decision

The report reads two new calls into the engine core: `materialRow`, the address of a live
material's row of values, and `materialFeatures`, its feature bits. A mirror of the values in
TypeScript was rejected. It would be a second copy, and the inspector's record of the values
exists only in a development build.

The rules for one mesh:

- An unlit material gives the path `unlit` alone, and a custom material `custom` alone. A custom
  material's WGSL decides its own light, so the engine cannot judge it.
- A material has a diffuse color when its color is above black, and its metalness factor is below
  1 or it has a metalness map. Many models give a factor of 1 with a map whose texels lower it.
  The factor alone would call such materials metal.
- A light map counts only on a material with a diffuse color, at a row intensity above 0. A mesh
  that lacks the second set of texture coordinates that its light map reads has no light-map path,
  and raises W1443.
- The environment counts when the scene has one at an intensity above 0, and the material's
  `envIntensity` is above 0. The probe grid counts on a material with a diffuse color, unless its
  `environmentDiffuse` is false ([D-450](D-450-light-mapped-surface-shading.md)). That option
  keeps the reflection of the environment and the probes, so their paths stay.
- A reflection probe counts when the device draws probes and the material's `envIntensity` is
  above 0. The material's `probeReflections` must not be false.
- A light reaches a mesh when a camera that draws the mesh shares a layer with the light, as the
  render layers page says. An ambient or hemisphere light gives diffuse light alone, so it counts
  only on a material with a diffuse color.
- A light's range, a spot light's cone and a probe's box do not limit a path. A spatial test was
  rejected. A mesh that it found lit could move out of reach in the next frame. The faults that
  the owner met were faults of materials and layers.
- A shadow catcher draws no color of its own, so it never raises W1446.
- Instance batches count, part by part. Sprite, point and line batches draw their own unlit
  materials, so they do not.

The report gives each material a `kind`, `'standard'`, `'unlit'`, `'custom'` or
`'shadowCatcher'`, in place of an unlit flag. A material from a model file takes the file's name
for it, and another shows as `material <n>`. A light map's address is the file that
`assets.loadLightMap` loaded, which the texture now keeps.

The check:

- One setting covers W1443 and W1446. The default is `'warn'`, as for `lightMapUvCheck`
  ([D-447](D-447-light-map-padding-and-uv-check.md)) and `directionCheck`
  ([D-449](D-449-light-map-diagnostics-and-warning-codes.md)): a development build warns once for
  each mesh and cause, and a release build checks nothing. The value `'error'` throws E1439 in
  every build, and `'off'` checks nothing. A default of `'error'` was rejected: a scene that a sketch lights in
  its first frame would fail its start.
- The check runs when the setup ends, so `'error'` fails the start. It runs again after a change,
  in the frame after the sketch's updates and before the batch update. A later error reaches
  `onSketchError`.
- A count on the scene marks the changes that can move a path. An object counts when it comes,
  goes, takes another parent, or changes its visibility, layers, mesh or material. A setter that
  keeps the value adds nothing.
- A camera's layers, a view and a scene pass count too. So do an instance batch, a probe, the
  probe grid, the override material, and an environment that comes or goes.
- A material that changes joins a list once, and the check reads its row again. The check reads
  the scene's meshes again only when what the material takes light from changed. So a frame that
  moves objects and changes a roughness compares a count and the length of a list.
- `lightMapUvCheck` and the lighting check stay apart. `lightMapUvCheck` finds the triangles that
  collapse in a model's second set of texture coordinates, when the model loads. The lighting
  check finds a mesh that has no second set, as the scene draws it.

## Consequences

- `scene.lightingReport()` is in the engine's API, with the types `LightPath`, `LightingCheck`,
  `LightingReport`, `LightingReportMaterial` and `LightingReportMesh`. The sketch option
  `lightingCheck` and the error E1439 are new. The inspection channel has a `lighting` call.
- The table of warnings fills in where W1443 and W1446 come from. The scene page holds the paths,
  the report and the check, and the sketch page the option. The develop skill's quick reference
  and its troubleshooting table name them.
- The sketch runner's file grows by about 2.9 KB after Brotli. A `Size-Growth:` trailer names it.
