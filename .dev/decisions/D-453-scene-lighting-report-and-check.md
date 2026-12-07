# D-453: The scene's lighting report and lighting check

Status: decided and built. `scene.lightingReport()`, the inspector's `lighting` call, the sketch
option `lightingCheck`, the raiser of W1443 and W1446, E1439 and the material `name` are in the
engine. Task: none.

Summary: The report reads the engine core's material rows, builds and places, and the scene's
records, so every build gives the whole report.

A path counts only where it reaches a part of the material that carries its color. The rules load on first use. On an Apple M3 Max, a
frame with no change costs about 3.6 ns. A check after a change takes 0.21 ms over 1,000 boxes lit only by 16
lamps, and 11.23 ms over 10,000 lit by 128 lamps.

## Question

A props page lost its metal reflections, and a prop drew black, and nothing named either fault
before a person saw the frame. A venue's own test listed each mesh's light paths in application
code. How does the engine list them for every project, and when does it warn or fail on its own?

## Rule

- A test that runs on a production build gets the whole report, never an empty list.
- One copy of the data. The report reads each value where the engine keeps it, so it cannot drift
  from what draws. Where the shader decides, the report reads what the shader uses.
- A frame with no change pays nothing. A frame allocates nothing unless the check warns.
- A release build pays only for what it asks for. A page that asks for no report and no `'error'`
  downloads none of the rules.
- A warning and an error name the mesh, its material and the cause, and say how to fix it.

## Data

| Measure | Figure | Run |
| --- | --- | --- |
| A frame with no change | 3.3 to 3.8 ns | `lighting-cost`, head `3b2ed60d8` |
| A check after a change, 1,000 boxes and 16 lamps | 0.21 ms | `lighting-cost`, head `3b2ed60d8` |
| A check after a change, 1,000 boxes and 128 lamps | 1.13 ms | `lighting-cost`, head `3b2ed60d8` |
| A check after a change, 10,000 boxes and 16 lamps | 1.86 ms | `lighting-cost`, head `3b2ed60d8` |
| A check after a change, 10,000 boxes and 128 lamps | 11.23 ms | `lighting-cost`, head `3b2ed60d8` |
| The report, 1,000 boxes and 16 lamps | 0.74 ms | `lighting-cost`, head `3b2ed60d8` |
| The report, 1,000 boxes and 128 lamps | 3.09 ms | `lighting-cost`, head `3b2ed60d8` |
| The report, 10,000 boxes and 16 lamps | 5.88 ms | `lighting-cost`, head `3b2ed60d8` |
| The report, 10,000 boxes and 128 lamps | 28.58 ms | `lighting-cost`, head `3b2ed60d8` |

How the data was produced:

The `lighting-cost` test page built a grid of boxes of one dielectric. It put 16 or 128 lamps above them, and each lamp's range covered a block of the boxes. Nothing else reached the boxes.

So the check asked the engine core about the lamps in turn until one reached a box, its slow case. The sketch timed 15 rounds of each measure at its fifth frame and gave the median.

Chrome ran it on this MacBook Pro's Apple M3 Max, on the WebGPU tier, with one Playwright worker. The job queue held a quiet window, so no other run shared the machine, and the 1-minute load was 5.2 before and 5.2 after. The command was `NULL3D_LIGHTING_COST=1 bun run test:browser -- lighting-cost.spec.ts --workers=1`. The check and the report run on the sketch's thread.

## Look

The report and the check read state and draw nothing, so no picture changes.

## Decision

### What the report reads

The report reads three kinds of state from the engine core:

- `materialRow` and `materialFeatures` give a live material's row of values and its feature bits.
  A mirror of the values in TypeScript was rejected. It would be a second copy, and the
  inspector's record of the values exists only in a development build.
- `pairLight` says whether a mesh draws with its material, and whether that build reads the probe
  grid, with and without area lights in the scene. It asks the same function that picks the
  pipeline, so the report follows the builds. When the engine gives the grid to the area-light
  builds, only that function changes.
- `lightReaches` tests a point, spot, rectangle or tube light's range against an object's world
  sphere. `probesReach` tests the reflection probes' boxes, each grown by its blend. Both read the
  places that the last transform update left.

Textures have no names, so the report keeps the address of the file that made a light map. A light
map that no file load made has no address. A destroyed light map does not count, as the core then
draws the material's color alone.

### The color rule

A path counts only where it reaches a part of the material that carries its color. One helper,
`materialParts` in `scene/material-parts.ts`, says which parts a material has:

- A diffuse part: the color is above black, and the metalness factor is below 1 or a metalness map
  can lower it. Many models give a factor of 1 with a map whose texels lower it. The factor alone
  would call such materials metal.
- A colored reflection: the color is above black, and the metalness is above 0.

A dielectric's reflection takes no color of its own, so it is not a path. A white wall with
`environmentDiffuse: false` under an environment alone draws its uncolored reflection and no wall
color, so it raises W1446. A material whose color is black carries no color in either part, so it
raises nothing, like a shadow catcher.

The rules for one mesh:

- An unlit material gives the path `unlit` alone, and a custom material `custom` alone. A custom
  material's WGSL decides its own light, so the engine cannot judge it.
- A light map counts on a diffuse part, at a row intensity above 0, on a mesh with texture
  coordinates. A mesh with only its first set reads a map of the second set there. The map lights
  it in the wrong place, and W1443 alone names it.
- A mesh with no coordinates draws without its maps, so the map is no path. W1443 then names "no
  texture coordinates", and W1446 follows when nothing else lights the mesh.
- Both rules follow `mapCoordinates`, the vertex layout's helper that feeds the first set into the
  second's place. The rules keep their own copy of its two tests, and a unit test compares the two
  for every format and set. Importing the helper split the engine's start into two more files,
  as only the drawing code had held it.
- The environment counts at an intensity above 0, on a material whose `envIntensity` is above 0.
  It lights a colored reflection, and a diffuse part whose `environmentDiffuse` is not false
  ([D-457](D-457-light-mapped-surface-shading.md)).
- The probe grid counts at an intensity and an `environmentWeight` above 0, on a diffuse part
  whose `environmentDiffuse` is not false, where the build reads the grid. The material's
  `envIntensity` does not scale the grid in the shader, so it does not here. At an
  `environmentWeight` of 1, the grid takes the place of the environment's and the probes' diffuse
  light.
- No build reads the grid beside a rectangle or tube light, shown or not. Nor does a build with a
  clear coat or sheen, transmission, weighted blending, or a bump, displacement or parallax map.
- A reflection probe lights as the environment does, where its grown box meets the mesh's bounds,
  on a material whose `probeReflections` is not false. A decal reads no probes.
- A scene light counts at an intensity above 0 and a color above black. It must share a layer with
  a camera that draws the mesh. An ambient or hemisphere light gives diffuse light alone, so it
  counts only on a diffuse part.
- A view keeps the first four shown directional lights that share a layer with it, in the order of
  their creation, as the core does. A dark one still takes its place.
- Emissive light, transmission and unlit shading count on every material.
- Instance batches count, part by part. Every range and every probe reaches a batch's rows, as
  the rules test no row's place. Sprite, point and line batches draw their own unlit materials, so
  they do not count.

What the rules do not judge, so a path is the least that a lit mesh needs:

- Shadows, a spot light's cone and an area light's face.
- The screen-space bounce light and planar reflections, which give no light of their own.
- The cap on the reflection probes that one frame lists, and the share of a light map that
  transmission takes.

The report gives each material a `kind`, `'standard'`, `'unlit'`, `'custom'` or
`'shadowCatcher'`, in place of an unlit flag.

### Material names

Every material create call takes an optional `name`, and `material.name` gives it. A material from
a model file takes the file's name through the same option. The report, its warnings and its errors
show the name, which is fixed at creation.

A material without a name is named `material <n>`, with its place among the engine's materials,
which counts from 1. Textures have no naming rule to follow, so the engine's place serves.

### The check

- One setting covers W1443 and W1446. The default is `'warn'`, as for `lightMapUvCheck`
  ([D-447](D-447-light-map-padding-and-uv-check.md)) and `directionCheck`
  ([D-456](D-456-light-map-diagnostics-and-warning-codes.md)): a development build warns once for
  each mesh and cause, and a release build checks nothing. The value `'error'` throws E1439 in
  every build, and `'off'` checks nothing. A default of `'error'` was rejected: a scene that a
  sketch lights in its first frame would fail its start.
- One reader, `checkModeFault` in `errors/checks.ts`, refuses a value that is not a mode for all
  four settings. One rule, `checkRuns`, says whether a build runs the lighting check or a model's
  coordinates check. The glTF loader and the lighting rules take it from their callers. The light
  map's direction check also runs for a load with `report: true`.
- The check runs when the setup ends, so `'error'` fails the start. After a change, it runs again
  between the frame's transform update and its batch update. So it reads the places that the frame
  draws. A later error reaches `onSketchError`.
- A count on the scene marks the changes that can move a path. An object counts when it comes,
  goes, takes another parent, or changes its visibility, layers, mesh or material. A setter that
  keeps the value adds nothing.
- A camera's layers, a view and a scene pass count too. So do an instance batch, a probe, the
  probe grid, the override material, and an environment that comes or goes. A light's intensity or
  color counts when it crosses zero, and a batch's count of rows when it reaches 0 or leaves it. A
  destroyed texture counts, as it may be a light map.
- A move does not count. The check judges places when it runs, and `scene.lightingReport()`
  judges them again when a test asks. A probe's box and intensity count as moves.
- A material that changes joins a list once, and the check reads its row again. The check reads
  the scene's meshes again only when what the material takes light from changed. So a frame that
  moves objects and changes a roughness compares two counts and the length of a list.
- Without a probe grid, the check asks the core about a mesh's build only for a mesh that would
  warn. So most meshes cost no call into the core.
- Before the first frame, a rule that reads places first brings the world up to date, as a scene
  query in the setup does.

### Why this pass differs from the one that D-447 rejected

D-447 rejected a check that every light-mapped mesh pays at first draw. The map's binding is the
sketch's, so the thread that draws cannot know it without a pass over the scene. This check is that
pass, on the sketch's thread, which holds the bindings, and it runs only after a change.

The two checks find different faults. `lightMapUvCheck` reads a model file at load, and finds the
triangles that collapse in its second set of texture coordinates. It knows no binding.

The lighting check reads the bindings as the scene draws them, and finds a mesh whose set is
missing. It reads no triangles, so neither check repeats the other's counts.

### The rules load on first use

The report and the check live in `scene/lighting.ts`, which the engine imports on first use.
`scene.lightingReport()` therefore returns a promise. Where the check runs, the sketch runner
starts the download before the setup and waits for it before the check that ends the setup.

The module imports no engine code but constants and types, as the glTF loader does. A module that
it shared with the start would get a file of its own, which every page would download. A release
build would also keep that module's development checks.

The scene hands the rules the warning printer, the error class and the build's check rule. The rules
read the scene's records through the scene, and the count of destroyed textures through the scene's
change count.

The role that each object has to the rules sits in `scene/lighting-roles.ts`, which holds numbers
alone, so the bundler copies them into both files. A value import of the scene module had moved the
scene's resources out of the sketch runner's file into a new file.

A development build downloads the rules for the default `'warn'`. A release build downloads them
only for a report or for `'error'`. A failed download gives E1406 to a report, and fails the start
with `'error'`. With `'warn'`, it prints the cause once and the check stays off, since a check that
only warns must not stop a page. The sketch runner keeps only the glue: the scene's change counts
and the material list.

## Consequences

- `scene.lightingReport()` is in the engine's API, and returns a promise. The types `LightPath`,
  `LightingCheck`, `LightingReport`, `LightingReportMaterial`, `LightingReportMesh` and
  `MaterialName` are new. So are the sketch option `lightingCheck`, the error E1439 and the
  material option `name`. The inspection channel has a `lighting` call.
- The engine core gains `pairLight`, `lightReaches` and `probesReach`, with their unit tests.
- The table of warnings fills in where W1443 and W1446 come from. The scene page holds the paths,
  the report and the check, and the sketch page the option. The materials page and the three.js
  port mapping hold the name. The develop skill's quick reference and its troubleshooting table
  name them.
- The report and the check are a module of their own, which a release build downloads on first use and a development build before the first frame with the default check. At ff36bc781 it took 3.6 KB after Brotli for a page and 3.5 KB for the sketch worker; the sketch runner's own file was 78.8 KB there, against 77.6 KB at bdf87933f. A release build that asks for no report and no `'error'` downloads none of it.
