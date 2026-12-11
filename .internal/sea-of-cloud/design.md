# Sea of cloud timelapse on the engine's volumetric clouds: design and status

This branch carries the design of the sea-of-cloud demo to another computer. It never merges. The
demo itself lives on the branch `hiddentao/sea-of-cloud-demo`.

## 1. Status

### What runs today

The first version of the demo runs on the engine as it is today. It is on the branch
`hiddentao/sea-of-cloud-demo`, pull request #835, with `main` merged in after the grain fix
(e8195e2f3, #834). It changes no engine file: it adds `examples/sea-of-cloud/` (the sketch, the
panel and their tests), one entry in `examples/demos.ts`, its reference pictures and a section of
`.dev/examples.md`.

To open it, in a checkout of that branch:

```sh
bun install
bun run build
bun run dev
```

Then open `https://localhost:5174/examples/?demo=sea-of-cloud`, or pick "Volumetric clouds" under
"Light, materials and effects". With `NULL3D_HTTPS=0` the address is
`http://localhost:5173/examples/?demo=sea-of-cloud`. Press H or the button at the bottom to open
the panel.

What it shows:

- The camera stands at 2,200 m under the engine's volumetric cloud layer and looks west, up at the
  clouds' undersides, toward the sunset. A drag turns the view in place. The engine shades along
  the view line: a cloud glows most toward the sun, its thin edges shine, its thick parts darken.
- The physical sky and `timeOfDay` give the sun's path, its reddening and the exposure. The demo
  opens the exposure by up to 3.5 stops at dusk, as a timelapse camera does, so the blue hour keeps
  its colour.
- A timelapse clock runs the evening from 16:30 to 19:30 at 120x and loops, about 90 s a loop. It
  opens at 17:49, so the first view is golden light on the clouds; sunset and the blue hour follow
  within 20 s.
- The wind carries the clouds. They swell and fade in a slow cycle and thin after sunset.
- The panel: an hour dial with Play and Pause; timelapse 10x to 600x; cloud speed; thickness (the
  clouds' density, because the layer has a fixed depth); cover; growth; cloud size; haze. A turn of
  the dial holds: a clock set past the evening runs on through the night and loops once it reaches
  the evening again.
- The cloud steps follow the preset: Low 16, Medium 32, High 48, Ultra 64, each the engine's count
  for the preset above. A budget lets the frame-budget governor cut them to half before it lowers
  the render scale.

Checks:

- The panel's unit tests: 8 of 8 pass. They check the slider limits, the play button, the clock's
  loop and pause, that a dial set past the evening holds, that the wind alone moves the clouds while
  the speed setting stays fixed, that the clouds thin after sunset, and that the size and haze reach
  the sky's settings.
- The commit's checks pass: style, the type check of all 41 projects, generated files, decision
  records and commit message rules.
- The image test draws the held frame on the WebGPU, compatibility and WebGL2 paths in headless
  Chrome for Testing on the real GPU, and passes 3 of 3 against the Mac references.
- The demo's page runs with no console errors, and the panel's dial, Play and Pause and tabs work.

Limits of this first version:

- The camera looks up at the clouds. The engine's cloud layer has no height, so no view from above.
- One layer only, with a fixed depth. Growth is a cycle of cover and density, not towers.
- The grain fix (#834) removed the fine speckle where the clouds meet the horizon. That band is now
  smooth and a little duller.

Done toward merging into `main`:

- The real-GPU reference pictures of `demo-sea-of-cloud` on the WebGPU, compatibility and WebGL2
  paths, drawn on a Mac's GPU after the grain fix. The fix moved about 6.2% of each picture, all in
  the band of far cloud over the horizon. The test passes 3 of 3 against them.
- The examples' shader list: the demo's live and held pages at Low and High on the three paths use
  six words, and the list holds all six, so it needs no change.
- The software renderer: the demo asks for its own cloud steps, so CI's software renderer marches
  its clouds. Drawn locally with `CI=1` after the grain fix, under a load near 300, each path takes
  39 to 43 s of the demo's 180 s budget (10 to 13 s before the fix, on a quieter machine), and the
  pictures match the real-GPU ones.

- The software set's reference pictures, drawn by the pull request's first CI run (48780557856) in
  2.8 to 4.1 s per path, and accepted. The second run (48788090452) passed every job.

The fresh review is done. It found the code sound, and asked for five changes, all made on the
branch: the pull request's description says plainly that this is phase 0; the demo's text says
what the camera sees; the sky's docs page links the demo, and the docs and the develop skill say to
drive the clouds' `time` from the sketch's own clock; a turn of the hour dial holds; and the cloud
steps follow the preset, which the governor can now cut.

The fixes are on the branch (853f5d76c). The step change moved the compatibility and WebGL2
pictures by about 1.5 red levels per pixel, as faint even noise; the Mac references are redrawn
(a2eb7e417) and pass 3 of 3. The software references came from CI run 48796276295, started by
hand with `gh workflow run ci.yml --ref hiddentao/sea-of-cloud-demo`, because a draft runs no
checks; they are accepted (21c67aff1). That run's only real failures were those two pictures. A
third job lost its browser session ("Failed to find browser context") before the ocean demo's
sky test drew anything; its rerun, attempt 2 of the same run, had not ended at the handover.

Where phase 0 stands at the handover: the demo branch's last commit is 21c67aff1, and the
pull request is a draft with the phase 0 description. Nothing is left to commit. The demo needs
no more work until the layered clouds land. The frame-rate script is in
`.internal/sea-of-cloud/tools/fps.ts`: run it from the demo checkout's root with the dev server
on plain HTTP (`NULL3D_HTTPS=0 NULL3D_PORT=6273 bun run dev`), in a quiet GPU window that the
lead opens, holding the GPU lock.

The owner decided to hold pull request #835 open as a draft until the layered clouds land. They
are built on `hiddentao/layered-clouds` by separate work. Once they merge into `main`:

1. Merge `main` into `hiddentao/sea-of-cloud-demo` (merge, never rebase).
2. Build the full scene on the layered clouds' opt-in: the camera above a sea of cloud, several
   layers, growing cumulus and cumulonimbus towers, and controls for each layer's thickness.
3. Set the demo's cloud steps and their budget for the layered type, and replace the rough GPU
   time in the sketch's budget with a measured one.
4. Redraw the Mac references, take the software references from a CI run, and record the shader
   words the new pages use.
5. Time the frame rates on a Mac in a quiet GPU window, for the demos guide.
6. Update the pull request's description, get a fresh review, and only then mark it ready.

Frame rates wait for that scene, because it changes the cost.

The demos guide (`.dev/examples.md`) already lists the demo and its choices.

### What is missing

The demo runs on the engine as it is (phase 0 below). The engine's volumetric clouds cannot yet
show the owner's look:

- the sea of cloud below the camera, seen from above;
- several layers at real heights, with a true thickness setting;
- towers and cumulonimbus that grow and decay;
- light through the clouds: rims, dark cores, the earth's shadow climbing the towers;
- haze toward the sky's own horizon colour, and light rays.

Each needs engine work, in sections 4 and 6. The owner's decisions on that work are in the next
section.

### The owner's decisions

1. **The layered clouds are an opt-in.** A page keeps today's clouds by default, and the five flat
   cloud keys keep working as now. A page opts into the new layered type, which costs more GPU time.
   The flat keys are not replaced; the choice is the page's (section 5.1).
2. **Medium stays on the flat cloud layer.** There is no lighter volumetric tier for Medium. On Low
   and Medium the layered type draws each layer as a flat plane at its height (A3).
3. **The engine work (phases A to E) starts only after `hiddentao/fix-volumetric-cloud-grain`
   merges into `main`.** Until then the demo stays on today's engine (phase 0).

### Time estimate

| Work | Estimate |
| --- | --- |
| Phase 0, the demo on today's engine | Done, on `hiddentao/sea-of-cloud-demo` |
| Phase 0 on hold as a draft until the layered clouds land (review fixes, references, docs done) | None now |
| A. Clouds at real heights, seen from above, at reduced size with frame averaging that knows each cloud's distance | 1 week |
| B. Sunset light: light march, the sun at each cloud's height, phase, multiple scattering, haze toward the sky | 3 days |
| C. Cloud kinds, towers that grow and decay, boil | 1 week |
| D. Several layers, shade between layers, light rays | 3 days |
| E. Reflection map, CPU diffuse light, flat tier, presets, WebGL2, docs, decision record, device runs | 1 week |
| Total for the full look | 3 to 4 weeks |

The engine work starts after the branch `hiddentao/fix-volumetric-cloud-grain` merges (decision 3).
It adds frame averaging and noise filtering to the same march and edits the same files.

## 2. The reference video

A 9.2 s sunrise timelapse over a sea of cloud, 1920 x 1080 at 29.97 fps, from the owner. To remake
the frames that this section names, run in a folder of your own:

```sh
ffmpeg -i <video> -vf "fps=1,scale=1280:-1" f_%02d.jpg
ffmpeg -ss 2.0 -i <video> -frames:v 1 pair_2.0.png
ffmpeg -ss 2.2 -i <video> -frames:v 1 pair_2.2.png
```

The frames are not in git: they are another person's video.

- **First thing a viewer sees:** the sun's glow and very bright rims on backlit tower tops against
  an orange sky (frames at 1 s and 4 s). Second, the tops boil and collapse while the camera stays
  still.
- **Camera:** locked off, long lens, looking into the sun. The horizon stays on one row about 37%
  down the frame.
- **Layers:** a low sea of cumulus fills the lower 60%; rows of cumulus towers rise from it, some
  above the horizon line, so the camera stands at about 3 km over a deck at about 2 km; thin flat
  sheets at the far horizon; high streaky cirrus. No anvils; the owner asked for cumulonimbus, so the
  design adds them.
- **Motion:** about 100 to 270 times real speed. Tops grow and fall within about a second. Sideways
  drift is small beside the boil.
- **Light over time:** a navy deck with rims only (0 to 1 s); rays through the gaps (2 to 3 s);
  gold rims, slate-blue faces, glowing haze between rows (5 s); a pale wash as the exposure opens
  (8 s).
- **Colours** (sRGB): sky over the horizon rgb(180, 90, 45) at 1 s and rgb(222, 146, 104) at 5 s;
  upper sky rgb(247, 189, 132) at 5 s; deck in shade rgb(0, 0, 19) at 1 s; shaded faces
  rgb(30, 44, 74) at 5 s; far deck in haze rgb(161, 113, 100). Warm against cool.
- **Sunrise to sunset:** played backwards it is a sunset. A sunset adds the earth's shadow climbing
  the clouds, pink high tops after the deck goes grey, and the blue hour.

## 3. Why the engine, and its rules

- **D-173, rulings 1 and 2:** clouds live in one place, the core sky. No cloud add-on is planned.
  So the demo uses the core sky, and every new cloud feature is a new setting of that sky.
- **D-297:** the same settings drive the flat layer (Low, Medium) and the volumetric tier (High,
  Ultra). Every setting keeps its meaning on every tier. The tier loads on first use. Its cost is the
  quality setting `cloudSteps` (Low 0, Medium 0, High 32, Ultra 48).
- The engine's sky shader already binds the physical sky's transmittance and sky-view tables and a
  real 3D noise texture. A demo-only shader has neither, so the engine route is also the cheaper one.

An earlier draft of this design drew the clouds with the demo's own passes. The owner chose the
engine's clouds instead, so that design is dropped. Its two shader sketches stay in `sketches/` as
technique notes for the engine's march and growth map.

## 4. What the engine's clouds do today

Read at main: `crates/null3d-shaders/wgsl/lib/cloud_volume.wgsl`,
`crates/null3d-shaders/wgsl/sky_volume_physical.wgsl`, `crates/null3d-render/src/cloud_noise.rs`,
`crates/null3d-render/src/physical_sky.rs`, `crates/null3d-render/src/background.rs`,
`packages/engine/src/scene/background.ts`, `docs/api/environment.md`,
`.dev/decisions/D-297-volumetric-clouds.md`.

### What it can do

| Ability | How |
| --- | --- |
| Volumetric clouds over the physical sky, lit by its sun and moon | A second blended draw in the background pass, after the sky |
| Sunset colour | The sun's light is the air's transmittance from the camera toward the sun, from the sky's table |
| Sky light | The sky-view table's light straight up |
| A rim toward the sun | Phase `0.4 + 0.6 cos^8`, plus an edge term on the body |
| Drift and slow change | The field moves by `time x cloudSpeed`; its vertical coordinate moves with the drift too |
| Settings | `cloudCoverage`, `cloudDensity`, `cloudElevation`, `cloudScale`, `cloudSpeed`, `time`; cost by `cloudSteps` |
| No banding | A fixed per-pixel jitter of the first step |
| Reflections | The sky map draws the clouds at up to 16 steps; the CPU diffuse light models the flat layer |
| Low cost | At most 0.1 ms on a Galaxy S25 and about 1 ms on an iPad (10th generation), 32 steps |

### What it lacks for this look

| Gap | Today | Effect |
| --- | --- | --- |
| A view from above | The slab sits at `1 / (d.y x elevation)` along each direction, in sky units. It ignores the camera's position and `altitude`. A ray with `d.y <= 0` draws nothing | No sea of cloud under the camera |
| Real heights | `cloudElevation` is a number from 0 to 1 | Layers cannot sit at 1.2 km and 9 km |
| Several layers | One slab, one set of settings | No deck, towers, mid layer and cirrus together |
| Thickness | The slab's depth is a fixed share of its distance | No thickness setting; density is the nearest |
| Chunky shapes, kinds | 64-cube value noise and one height profile | Soft blobs; no towers or anvils |
| Shape change | Tied to the drift | No boil without drift |
| Growth | None | Towers cannot be born, climb or decay |
| Light through the cloud | Shade is `exp(-3 x depth)` along the view ray, not toward the sun | Sunlit and backlit faces shade alike |
| Light at each cloud's height | The sun's light at the camera, cut at the camera's horizon | No earth's shadow on the towers |
| Light between layers | None | No long tower shadows |
| Phase | One broad lobe | Weak silver lining |
| Multiple scattering, powder | None | Flat insides |
| Haze on far clouds | The background fog's share and a fade near the horizon | Far rows do not melt into the horizon's colour |
| Light rays | None | No rays through gaps |
| Grain at low cost | A full-size march, fixed jitter | A heavier march costs too much at full size |
| Medium, WebGL2 | The flat layer unless the page sets `cloudSteps` | The demo sets it |

## 5. Proposed engine changes

### 5.1 Public options

A nested `clouds` option on the physical sky turns on the layered type, with layers at real heights
in metres from the same ground as `altitude`. Without it, the sky draws today's clouds from the five
flat keys, as now:

```ts
scene.setBackground({
  atmosphere: {
    ...day.atmosphere,
    altitude: 3000,
    time: simulatedSeconds,
    clouds: {
      layers: [
        { kind: 'cumulus', base: 1200, thickness: 700, coverage: 0.85, towers: 0.35, top: 5000 },
        { kind: 'cumulonimbus', coverage: 0.2 },
        { kind: 'altocumulus', coverage: 0 },
        { kind: 'cirrus', coverage: 0.45, opacity: 0.5 },
      ],
      wind: 8,
      windDirection: 90,
      boil: 1,
      growth: 1,
      shafts: 0.5,
      seed: 0,
    },
  },
});
```

The choice of type (owner decision 1):

- **No `clouds`:** today's clouds. `cloudCoverage`, `cloudDensity`, `cloudElevation`, `cloudScale`
  and `cloudSpeed` keep their meaning, their defaults and their look on every tier. Every existing
  page and picture stays as it is.
- **`clouds` given:** the layered type. The five flat keys are not read while `clouds` is set, and
  the docs say so. A page switches back by setting `clouds` to `undefined`, so a demo can offer the
  two types as a control. `time` drives both types.
- The analytic `sky` keeps the three.js keys and today's tier only, so ports keep their look (D-52,
  D-173 ruling 1).
- The layered type loads its shaders, noise and growth map on first use, as today's tier does
  (`[first_use.clouds]`), so a page that never opts in pays nothing for it.

Each layer, at most 4:

| Option | Range | Default | Meaning |
| --- | --- | --- | --- |
| `kind` | `'stratus'`, `'stratocumulus'`, `'cumulus'`, `'cumulonimbus'`, `'altocumulus'`, `'cirrus'` | `'cumulus'` | Profile, noise mix, towers, lifecycle; cirrus is a sheet |
| `base` | 0 to 15,000 m | St 400, Sc 1,000, Cu 1,200, Cb 1,200, Ac 4,500, Ci 9,000 | Height of the base |
| `thickness` | 0 to 3,000 m | St 300, Sc 500, Cu 700, Cb 1,000, Ac 600, Ci 0 | Depth of the body |
| `coverage` | 0 to 1 | 0.5 | Share of the sky; 0 removes the layer |
| `density` | 0 to 4 | 1 | Extinction factor; 1 is about 0.05 per metre |
| `size` | 200 to 50,000 m | Sc 1,500, Cu 2,500, Cb 15,000, Ac 800, Ci 6,000 | Width of the main features |
| `towers` | 0 to 1 | Cu 0.3, Cb 1, others 0 | Share of tower cells that hold a tower |
| `top` | `base` to 15,000 m | Cu 4,500, Cb 11,000 | Height of the tallest tops |
| `lifetime` | 60 to 14,400 s | Cu 1,500, Cb 5,400 | A tower's average life in `time` seconds |
| `opacity` | 0 to 1 | 1 (Ci 0.5) | A sheet's opacity |

All layers:

| Option | Range | Default | Meaning |
| --- | --- | --- | --- |
| `wind` | 0 to 100 m/s | 5 | Drift at the lowest layer; up to twice as fast at 10 km |
| `windDirection` | 0 to 360 degrees | 90 | Direction the wind blows toward |
| `boil` | 0 to 4 | 1 | Shape change apart from drift |
| `growth` | 0 to 4 | 1 | Factor on the tower lifecycle's clock |
| `shafts` | 0 to 1 | 0 | Strength of light rays through gaps |
| `seed` | whole number | 0 | Places the pattern and the towers |

Quality settings:

| Setting | Low | Medium | High | Ultra |
| --- | --- | --- | --- | --- |
| `cloudSteps` (exists) | 0 | 0 | 48 for the layered type (today's type keeps 32) | 64 (today's type keeps 48) |
| `cloudLightSteps` (new) | 0 | 0 | 6 | 6 |
| `cloudResolution` (new) | 0.25 | 0.25 | 0.5 | 0.5 |

Owner decision 2: Medium stays on the flat layer, so `cloudSteps` stays 0 on Low and Medium, and
WebGL2 and compatibility mode keep the flat layer by default. A page may still raise `cloudSteps`
itself, as the demo does. The new settings only change pages that opt into the layered type.

### 5.2 Work per gap

Costs are estimates at 1080p on an M1 Pro class GPU, High.

| # | Change | Cost | Grain and flicker |
| --- | --- | --- | --- |
| A1 | World-space march in `lib/cloud_volume.wgsl`: kilometres from the camera, shells of the planet's radius, camera height from `altitude` and the camera's y, camera x and z wrapped in f64 into the field's offset, rays below the horizon down to the ground sphere, steps that lengthen to the horizon | 1 to 1.5 ms | The branch's per-frame offsets and averaging, extended in A2 |
| A2 | The march moves to a full-screen step at `cloudResolution`, writing light, transmittance and a weighted distance. The averaging runs at that size. The background draw upsamples and blends | 0.2 to 0.3 ms; about 14 MiB | Reproject by the stored distance and the camera's and wind's motion; clamp to the neighbours in YCoCg; cap the history by the rate of change; reset on jumps |
| A3 | The flat tier draws each layer as a plane at its real height, from below or above, reading the growth map | 0.05 ms | None new |
| B1 | Light march: `cloudLightSteps` reads toward the sun, longer each step, body only, coarser mip | +1 to 2 ms | The jitter carries to the first light step |
| B2 | The transmittance table at each sample's height and sun angle, with a ground test: the earth's shadow climbs the towers | 0.1 ms | A smooth step over the sun's disc |
| B3 | Two Henyey-Greenstein lobes (0.85 and -0.2, 3:1) | free | None |
| B4 | Three scattering orders after Wrenninge (2013), powder that fades toward the sun | 0.1 ms | None |
| B5 | Energy-conserving steps (Hillaire 2016), albedo 0.99, sky light by height and bounce from a deck below. The layered type gets its own brightness test; today's `tests/image/physical-cloud-brightness.spec.ts` stays as it is | free | None |
| B6 | Haze toward the sky view's light by the air's transmittance, scaled by `aerialPerspective`; later a 32-cube air volume | 0.05 to 0.15 ms | Smooth |
| C1 | New noise: 64-cube Perlin-Worley shape (128 on Ultra), 32-cube Worley detail, 2D curl. Profiles per kind; erosion | +0.3 to 0.6 ms | Mip by footprint; detail fades with distance |
| C2 | Growth map: 512 x 512, centred on the camera, texels growing with distance; tower cells per layer; lifecycle grow 45%, stand, decay 30%, rebirth spread by a hash | 0.05 to 0.1 ms; 2 MiB | Full fade before rebirth; the clamp follows growth |
| C3 | `boil`: an updraft clock and a detail clock apart from the wind; slow curl warp | free | Steady motion |
| D1 | One march over every layer, skipping air above local tops; cirrus as a sheet | small; sheet 0.05 ms | As A2 |
| D2 | Shadow heights every 2 to 4 frames from the growth map toward the sun: long tower shadows and shade between layers | 0.05 ms | Averaged and filtered |
| D3 | `shafts`: quarter-size radial blur of the clouds' transmittance toward the sun | 0.1 to 0.2 ms | Jittered, averaged |
| E1 | The sky map marches the new tier at up to 16 steps from its centre | 1 ms a map stage, during refreshes | The map's blend |
| E2 | `sky_light.rs` models each layer above or below the camera | 0.1 ms CPU | None |
| E3 | A decision record for the layered type beside D-297, which stays the rule for today's type; docs; preset tables; `clouds-*` image tests; device notes | | |

Files: `packages/engine/src/scene/background.ts`, `crates/null3d-wasm/src/constants.rs` and the
generated `core.ts`, `crates/null3d-render/src/physical_sky.rs`, `background.rs`, `cloud_noise.rs`,
a new `cloud_weather.rs`, `frame_graph.rs`, `sky_light.rs`, the WGSL files `lib/cloud_volume.wgsl`,
`lib/sky_clouds.wgsl`, `sky_volume_physical.wgsl`, `sky_volume_panorama.wgsl`, `sky_physical.wgsl`,
`sky.wgsl` and new growth, march, resolve and shafts shaders, and `crates/null3d-shaders/shaders.toml`
(the new shaders join `[first_use.clouds]`).

### 5.3 Total cost

These costs apply only to pages that opt into the layered type. Pages on today's type keep today's
cost.

| Preset | Estimate a frame at 1080p, layered type |
| --- | --- |
| Ultra | 4 to 6 ms |
| High | 3 to 5 ms |
| Medium and Low (flat planes, owner decision 2) | 0.05 to 0.1 ms |
| A page that raises `cloudSteps` on Low, Medium or a phone | 4 to 7 ms |
| WebGL2 with `cloudSteps` raised | 4 to 7 ms |

Estimated from reads per ray, checked against Creek's 48-step march (about 1 ms) and today's tier
(at most about 1 ms on an iPad). Phones in this repository run far below theory: measure first.
Memory: about 18 to 25 MiB.

## 6. Build phases

| Phase | Engine | Demo | Proves |
| --- | --- | --- | --- |
| 0 (done; the demo until the grain fix merges) | None; the demo sets `cloudSteps` from the preset (16, 32, 48, 64) under a budget that the governor cuts | Physical sky, `timeOfDay`, timelapse clock, panel (time and play, timelapse, cloud speed, thickness as density, cover, growth as a cover cycle that thins after sunset, cloud size, haze), turn-in-place camera | The panel, the clock, the sunset sky, the engine's clouds on every path; the gaps of section 4 on screen |
| A | A1 to A3 with the branch's averaging extended, behind the `clouds` opt-in | The demo opts in; camera at 3 km over a deck; thickness becomes real; wind direction, altitude, drift; a control for the cloud type | The view from above, no grain at 30x to 600x; today's pictures unchanged |
| B | B1 to B6 | Haze reaches the clouds; looks tuned to the reference | Rims, blue faces, the earth's shadow, far rows melting into the sky |
| C | C1 to C3 | Tower height and amount, storm towers, growth, boil, new sky | Towers that grow, boil and decay; anvils |
| D | D1 to D3 | Mid and high layers, light rays, looks | Four layers, long shadows, rays |
| E | E1 to E3 | Quality on every path, image references, docs and skills | Budgets and pictures everywhere |

## 7. The demo's controls and the engine options

| Control | Range | Default | Engine option | Phase |
| --- | --- | --- | --- | --- |
| Time of day (dial) and Play | 0 to 24 h | 17:49 | `timeOfDay(hour, { model: 'physical', heading })`; `post.set({ exposure })` | 0 |
| Timelapse | 10x to 600x | 120x | The demo's clock: the hour and `atmosphere.time` | 0 |
| Cloud speed | 0 to 3 | 1 | Phase 0: the rate of the drift clock passed as `time`, with `cloudSpeed` fixed so a change never jumps the field. Later `clouds.wind` | 0 |
| Thickness | 0.1 to 1.6 | 0.9 | Phase 0: `cloudDensity`. Later `clouds.layers[0].thickness` | 0, A |
| Cover | 0.05 to 0.95 | 0.42 | Phase 0: `cloudCoverage`. Later `clouds.layers[0].coverage` | 0 |
| Growth | 0 to 1 | 0.6 | Phase 0: a slow rise and fall of `cloudCoverage` and `cloudDensity`, and a thinning after sunset. Later `clouds.growth` and `clouds.boil` | 0, C |
| Cloud size | 0.4 to 2.5 | 1 | Phase 0: `cloudScale`, divided by the size. Later `clouds.layers[0].size` | 0 |
| Tower height, tower amount, storm towers | 2,000 to 8,000 m; 0 to 1; 0 to 1 | 4,500; 0.35; 0.2 | `clouds.layers[0].top`, `.towers`, a cumulonimbus layer | C |
| Mid and high layers | 0 to 1,500 m and 0 to 1; 0 to 1 and 0 to 1 | off; 0.5 and 0.45 | `clouds.layers[2]`, `clouds.layers[3]` | D |
| Wind direction | 0 to 360 | 90 | `clouds.windDirection` | A |
| Sun direction | -90 to 90 degrees | 5 | `timeOfDay` `heading` | A |
| Haze | 0.2 to 4 | 1.6 | Phase 0: `atmosphere.haze`. Later also `aerialPerspective` on the clouds | 0, B |
| Light rays | 0 to 1 | 0.5 | `clouds.shafts` | D |
| Exposure | -2 to 2 EV | 0 | `post.set({ exposure })` | A |
| Altitude | 2,200 to 8,000 m | 3,000 | `atmosphere.altitude` | A |
| Lens | 20 to 70 degrees | 30 | Camera field of view | A |
| New sky | button | | `clouds.seed` | C |
| Looks | Reference, Calm sea, Towering, Storm at dusk, High sky | Reference | Sets of the options above | D |

The shared panel has one slider per group, so each slider is its own tab. A list of sliders per
group in `examples/lib/controls.ts` and `hud.ts` would let the later controls share tabs.

## 8. Risks and open questions

Risks:

1. Scope: the layered type touches Rust, WGSL, TypeScript and docs, and needs a decision record
   beside D-297. Because it is an opt-in, today's type, its pictures and its tests stay as they are.
2. The branch `hiddentao/fix-volumetric-cloud-grain` edits the same files; start after it merges
   (decision 3).
3. Two cloud types share the sky's shaders and settings. The shared code (the noise, the sun's
   light, the averaging) must not change today's type's pictures; its image tests guard that.
4. Phones: measured phone costs run far below theory.
5. CI's software renderer pins `cloudSteps=0` (`.dev/image-tests.md`); the tier's own tests keep a
   small march there.
6. Perlin-Worley noise on the CPU takes an estimated 0.2 to 0.4 s at 64 cubed; make it on the job
   workers or the GPU to keep the 10 s start.
7. At 600x, fast growth against the history cap may need a lower top speed.
8. WebGL2 devices without float render targets need the tier's existing fallback.

Questions for the owner:

1. Decided: the layered type is an opt-in beside today's clouds (decision 1).
2. Decided: Medium stays on the flat layer (decision 2).
3. Four layers enough? Storm towers on by default, though the reference has none?
4. 30 fps acceptable on phones?
5. Cloud shadows on terrain now, or later?
6. Sunset by default with a sunrise toggle?
7. Lens ghosts as in the reference, or none?
