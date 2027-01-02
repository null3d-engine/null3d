# D-580: Demos of places load the showcase scenes' scans and models

Status: decided and built.

Summary: a small demo that shows a place may load the scanned surfaces, trees, plants and furniture that the Creek and the Island load. Its sketch still shows one feature in under 150 lines, and its scenery sits in sibling files.

## Question

A feature demo makes its content in code, and loads files only when loading is what it shows. Demos of water, haze, terrain and low sun then stand on flat color and cone trees, and the plain scene hides the feature. May they load files?

## Rule

- The feature shows at first sight.
- The scene holds up beside a current game's.
- The first frame comes within ten seconds, and nothing shows before the scene has loaded ([hard rule 43](../../AGENTS.md#hard-rules)).
- The website ships no file twice.

## Data

The files are in the sample content already, because the showcase scenes load them.

| Files | Size | License |
| --- | --- | --- |
| Garden ground: moss, leaf litter, rock and gravel | 6,875 KiB | CC0 |
| Town surfaces: plaster, rubble, tiles, paving, boards | 6,651 KiB | CC0 |
| Oak, beech and birch, with ferns, hostas, flowers and a shrub | 5,398 KiB with a cave that no demo loads | CC0 |
| Azalea, juniper, autumn shrubs and moss cushions | 970 KiB | CC0 |
| Olive, cypress, stone pine and holm oak, with their far cards | 7,514 KiB | CC0 |
| Furniture, pots and lamps | 5,268 KiB | CC0 |

The sizes come from the sample content's manifest at its pinned commit. The starts have no figure from a computer with a real GPU.

## Look

The scanned scenes look better. A wall of real stone shows how a lamp's light falls on it, and a bank of gravel, reeds and trees gives the water something to mirror.

## Decision

Demos of places load the shared files through `examples/lib/scans.ts`, `flora.ts` and `objects.ts`. They take only CC0 files, so a developer may copy a demo with its content. The rocks, the reeds, the roots and the boat are made in code.

Rejected:

- **Better content in code alone.** Bark, leaves and masonry from noise do not reach the look of a scan, and each demo would carry hundreds of lines for them.
- **New models for each demo.** They add downloads to the website, and the shared ones suit the scenes.
- **The Creek's pines, boulders and statue.** They are under CC BY-NC, which stops a developer from selling a game that copies the demo.

Demos that teach one tool, such as picking, gizmos and math, stay plain. A plain scene makes them clearer.

## Consequences

- `examples/demos.ts` gives the reason in each such demo's `assets` field, and `tests/lib/images.test.ts` counts the shared loaders as loads.
- [Examples](../examples.md#the-shared-scenery) lists the shared files.
- A change to a shared file can move the pictures of every demo that uses it.
