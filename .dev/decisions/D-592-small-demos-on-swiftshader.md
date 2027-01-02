# D-592: Fifteen small demos draw a lighter preset on SwiftShader

Status: decided and built. The SwiftShader times and pictures await a CI run.

Summary: Fifteen small demos draw Low on SwiftShader alone, or Medium without MSAA for the light
shafts and the hero shadow, so each picture stays inside its 60 s wait without a raised limit. The
full High look stays what the real GPU, other browsers and the devices draw. Each demo keeps the
technique it teaches at the lighter preset, and the hero-shadow demo draws Medium without MSAA so
that its picture no longer matches the 1,024-tile test.

## Question

Which small demos need a lighter preset on CI's software GPU to keep the 60 s wait of their picture
tests, what does each still show there, and how do the hero shadow's pictures stay distinct? D-88
asks each use of `swiftShaderSwitches` to have a decision record of its own. `water` and `terrain`
have D-587 and `forest` has D-588; the others had none.

## Rule

- Keep the 60 s wait and every CI limit. A demo's picture on SwiftShader draws the lightest preset
  that still shows the technique the demo teaches.
- The full look stays the High picture of the real GPU, the other browsers and the devices.
- Every use of `swiftShaderSwitches` or a lower SwiftShader preset in a test names its record.
- Two tests of one scene draw different pictures on every environment.

## Data

### The demos and their presets

Each line gives the demo, its `swiftShaderSwitches`, and what the demo still shows at that preset
and what the lower preset leaves out. A preset's changes are those of the [quality preset
tables](../../docs/concepts/quality-preset-tables.md): Low draws the analytic sky and FXAA with two
shadow cascades of 1,024 texels, and turns ambient occlusion, contact shadows, volumetric fog,
screen-space reflections, bounce light, depth of field, parallax relief, soft particles and point
light shadows off. Medium draws the physical sky with FXAA and three cascades of 2,048 texels, and
turns ambient occlusion, bounce light and WebGPU's GPU occlusion culling off, halves the fog slices
and the anisotropy cap, and lowers contact shadows to four steps on WebGL2 and none on WebGPU.

| Demo | SwiftShader switches | What still draws |
| --- | --- | --- |
| `translucency` | `preset=low` | The sun through the leaves and petals, the tinted shadows and the lantern's lamp. Low's preset changes do not touch them |
| `decals` | `preset=low` | Every decal: road paint, puddles, cracks, the stains, gloss films, grime, and the walker clean of them. Point light shadows are off at Low, so the lamps' soft shadows draw at High and Ultra on the real GPU alone |
| `time-of-day` | `preset=low` | The day passing, the island, the sea, the lamps and their beams. Low draws the analytic sky, which still reads well above the floor of `demo-sky`'s band |
| `relief` | `preset=low`, `choice=parallax:On` | The displaced hills and boulders, the brick wall's parallax relief (the demo's own `?choice=parallax:On` turns parallax on past Low's preset), its surface masks and the bump-mapped caps. Low drops ambient occlusion |
| `particles` | `preset=low` | The flame, the lit smoke, the embers with their lights, the fireflies and the leaves. Low turns soft particles off, so the smoke meets the ground without the depth fade |
| `character` | `preset=low` | The Knight's blended walk, the sword swing, the snow cover, the boot prints and the capsule shadow. Low turns ambient occlusion off, which the capsule shadow does not need |
| `walk-and-fly` | `preset=low` | The controls, the temple, the braziers and the embers' lights, and the olive trees, cypresses and holm oaks within 50 m of the camera, with the rocks, in a cutoff with no fade band. Low leaves out the juniper, the moss cushions and the ferns, which draw above Low. Low turns volumetric fog and point light shadows off, so the lit fog and the brazier shadows draw at High and Ultra on the real GPU alone |
| `morph-flowers` | `preset=low` | The tulips' morph targets, each weight and the light through the petals. Low's preset changes do not touch them |
| `sound` | `preset=low` | The sound, the rain streaks, the wet moor and the wet standing stones. Low's preset changes do not touch them |
| `vegetation-wind` | `preset=low` | Every plant, the wind, the gusts and the grass backlight. Low draws fewer grass blades at the preset's share and drops ambient occlusion |
| `impostors` | `preset=low` | The tree models, the merged far meshes, the impostor cards and the baked pictures. Low's preset changes do not touch them |
| `real-light` | `preset=low` | The lamp, the sun and sky in lux, the three moments and the exposure value of each. Low draws the analytic sky, so the sky's light is its stand-in rather than the physical sky's scattering |
| `light-grid` | `preset=low` | The baked probe grid, the floor's bounce light in the hall and the red wall's tint. Every preset draws probe grids. Low turns ambient occlusion and the physical sky off |
| `light-shafts` | `preset=medium`, `antialias=preset` | The volumetric fog with its shafts, the local mist boxes and the trunks' shadows. Medium halves the fog slices to 32, and `antialias=preset` draws FXAA in place of MSAA, as D-588 does for `forest` |
| `hero-shadow` | `preset=medium`, `antialias=preset` | The hero shadow at the preset's 2,048-texel tile with its three cascades of 2,048 texels, the yard's sand, trees and tracks. Medium without MSAA draws FXAA |

`water` and `terrain` draw `preset=low` as D-587 records; `forest` draws `preset=medium` with
`antialias=preset` as D-588 records, which the merge keeps. `ocean` and the other demos that drew
no lighter preset keep their High picture on SwiftShader.

### The figures that exist

- The eight demos set at Low together (`translucency`, `decals`, `time-of-day`, `relief`,
  `particles`, `walk-and-fly`, `morph-flowers`, `sound`): their full High scenes took up to 319 s on
  a software GPU, past the 60 s their picture tests had; at Low each took at most 47 s. The commit
  that set them (`38d33c5d42`) records these figures from the software GPU that timed them, without
  naming its machine or run. Each still shows its technique at Low.
- `morph-flowers`: leaving out the lighting kinds it never draws cut its drawing from 195 s to 55 s
  on the software GPU (`f1f65dfd7b`).
- `light-grid`: `.dev/examples.md` recorded it at 36 s on a software GPU with four lighting kinds
  left out and 76 s with none, before it drew Low on SwiftShader. That record names no machine or
  run, so the demo takes Low here: 76 s is past the 60 s wait, and 36 s leaves less than the 2 times
  margin that D-88 asks.
- `particles` keeps its 300 s wait from main, whose comment records runs 52091367284 and
  52129157875: 60 s timed out after 242 presented frames on SwiftShader.
- The other demos' SwiftShader times have no recorded figure here. CI records each test's time in
  `tests/shard-times.json`, and `bun run test:browser-times --write --add --run <id>` writes them
  from a run.

### The walk-and-fly demo's Low scenery

The walk-and-fly demo's interaction test (`tests/image/demo-interaction.spec.ts`) drives the demo at
Low on SwiftShader and waits on sketch time. Its last wait asks for 1.5 s of sketch time. That is
six frames at the 0.25 s step cap, inside one wait of 60 s.

With the full scenery, the demo drew 227 trees, 203 rocks, 296 junipers, 74 moss cushions and 12
ferns. Of the trees, 211 stand within 120 m of the camera's place in the held picture. The rocks
and the juniper drew within that distance.

On an M3 Max's SwiftShader a frame took 0.55 to 0.65 s. Main's demo took 0.08 s a frame. The page
started in 42.5 to 46.5 s, where main's started in 16.6 s.

The failure values and test totals imply a frame of about 10 to 12 s when flying on a slow CI
runner. This is inferred, not timed. The six frames then pass the 60 s wait, and the test failed in
two of five runs.

`tests/shard-times.json` records the interaction test at 46 s on main. On the branch its three
passing runs took 110.4 s, 207.3 s and 222 s. Its two failing runs took 266.9 s and 269.3 s.

The demo now draws the same plants on every preset, and Low decides how many draw, as D-591's rule
asks. The juniper, the moss cushions and the ferns draw above Low only. The trees and rocks draw
within 50 m of the camera at Low. High and the presets above Low draw every plant as before.

Every Low draws the reduced scene, on SwiftShader, on a phone and for a visitor who picks Low. The
phone's Low look, start and frame rate are not measured.

The 50 m cutoff has no fade band at Low, because `lodFade` is off there. A tree leaves and returns
abruptly as the camera moves or flies. The hidden plants still load and are placed at Low, so
their share of the start is still paid.

On the same M3 Max's SwiftShader, at this change's commit, the test's frames took 0.21 to 0.30 s
and the page started in 30.6 s. The Low picture moves 1.47 per cent of its pixels, the far trees
and the undergrowth. That picture is the held frame inside the temple, not a view from fly height.

The real-GPU references on WebGPU, WebGL2 and compatibility mode stay byte-identical. The three
SwiftShader references of `demo-walk-and-fly` are redrawn by CI's next run.

### The hero shadow's three SwiftShader pictures

Before, `demo-hero-shadow` (the demo's own test, Low on SwiftShader with the preset's 1,024-texel
hero tile), `demo-hero-shadow-tile-1024` (Low, `?heroTile=1024`) and `demo-hero-shadow-ultra` (Low,
`?heroTile=4096`, halved to 1,024 by Low's 16 MiB shadow memory) all drew the same hero tile at Low.
D-591 gives the ultra test 72 MiB of shadow memory on SwiftShader, so it draws the 4,096-texel tile.
The demo's own test now takes Medium without MSAA, as `forest` takes in D-588, so it draws the
2,048-texel tile and three cascades of 2,048 texels. The three SwiftShader pictures now show a
1,024, a 2,048 and a 4,096 texel hero tile, and the real GPU keeps High (2,048), High with
`?heroTile=1024` and Ultra (4,096 with four cascades of 4,096). On compatibility mode, which runs
Medium at most, the demo draws the 2,048-texel tile and three cascades of 2,048 texels, the
1,024-tile test draws its own tile beside the same cascades, and the ultra test draws its
4,096-texel tile beside them with the page's shadow memory raised to 96 MiB (D-591).

### The preset-mode pictures of the two demos

`preset-mode-demo-vegetation-wind` and `preset-mode-demo-impostors` spread their demo's
`swiftShaderSwitches`, so they drew Low on SwiftShader too. At Low the demo's page draws the
preset's own mode, which is FXAA, and the preset-mode test names `antialias=preset`, so both tests
of each scene drew one picture. The WebGPU and WebGL2 preset-mode pictures now take `preset=medium`
on SwiftShader in place of the demo's `preset=low`: Medium keeps the preset's own FXAA that the
test shows, and draws a picture apart from the demo's Low, with fewer cascades and lighter shading
than the High picture that `tests/shard-times.json` records for them at 140 s and 25 s on WebGL2.
The compatibility variants keep the demo's `preset=low`, so both compatibility pages draw Low and
each variant shares its demo's compatibility picture.

### The tests that open a demo at Low

`tests/image/demo-card.spec.ts` and `tests/image/demo-sky.spec.ts` open the software GPU's short
list of demos at Low for `terrain` (D-587), `water` in `demo-sky` (D-587) and `time-of-day` in both.
The `time-of-day` entry belongs to this record: its sky check reads the analytic sky's band at Low,
and its loading card settles on the analytic sky within the wait.

## Decision

The fifteen demos in the table take the switches it names in `examples/demos.ts`, and the WebGPU
and WebGL2 preset-mode tests of `vegetation-wind` and `impostors` take `preset=medium` on
SwiftShader in `tests/image/manifest.ts`, while their compatibility variants keep the demo's Low.
The harness adds them only in the `chromium-swiftshader` environment. The real GPU, other browsers
and the devices keep the High picture, and the SwiftShader pictures are owed to CI's own drawing.

## Consequences

- CI's next drawn run draws the SwiftShader references of these demos at their lighter presets,
  `demo-walk-and-fly`'s three among them, and its browser jobs record their times. Refresh the
  times with `bun run test:browser-times --write --add --run <id>`, and accept the pictures with
  `bun run images:review --ci <run> --accept <demo>`. The real-GPU references keep the High look.
- Each demo's real-GPU reference changes only through the technique pass of D-591.
- A demo added to the list later needs its own section here or a record of its own, as D-88 asks.
