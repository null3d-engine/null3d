# D-503: The Creek's look

Status: decided and built. The Creek's land, models, rock, plants, water, air and light are remade to its goal picture. Tests hold its look on WebGPU, compatibility mode and WebGL2. The owner ruled that the Creek has no cloud shade in any mood.

Summary: The Creek is a garden on a round cliff that floats in a sea of cloud. Its look work rebuilds the garden, its rock, its plants and its water, and applies every AAA technique that has a subject in the scene. The cliff stands in and above the clouds, so cloud shade stays off in every mood; the Island uses it.

## Question

The goal picture for the Creek is `creek/concept.png`. Which parts of the scene change to reach the AAA look, and which owner rulings settle them?

## Rule

- Every technique applies where the scene has its subject, and only a preset or the quality control turns it off at runtime. No technique is optional.
- The Creek has no cloud shade in any mood. The cliff is meant to float in and above the sea of cloud, so shade from passing clouds does not cross the garden. Cloud shadows remain an engine feature for scenes on the ground.
- No motion blur runs in the Creek or the Island. A small demo of its own shows it.
- Focus blur opens only in close shots. The Creek's tour opens its lens by itself from 77 to 84 seconds.
- A sun or moon that has set is neither visible nor a light, and a full cloud cover closes the sky.
- Temporal smoothing stays off by default ([D-206](D-206-temporal-resolve.md)).
- No demo shows its scene before it is fully loaded.

## Data

| Measure | Result | Run |
| --- | --- | --- |
| Ground-cover shimmer, sprig crop | 24.64 to 24.74 dB masked, 31.67 to 32.40 dB blended; opaque body 31.04 to 31.34 dB and 32.34 to 33.19 dB | Creek at `?demo=creek&bench`, MacBook Pro M5 Max, WebGPU, High, 954 x 800; [D-473](D-473-creek-ground-cover-blend.md) |
| Ground-cover cost at the opening view | 42.7 to 40.3 frames per second, 37.0 to 42.7 ms GPU median, masked to blended | The same run |
| Light in shade, error against exact rays | Rock and ground 96% to 45% at 24 s and 66% to 34% at 84 s; plants 24% to 8% at 24 s and 14% to 7% at 84 s; at dusk, rock 45% to 16% and plants 44% to 14% | Creek, probes 2 m apart, WebGPU, pinned Chrome for Testing, Mac; [D-507](D-507-live-bounce-light.md) |
| Creek cloud difference from the reference | Far sea and towers 0.98 levels on WebGPU and 0.83 on WebGL2; opening 1.27 and 1.13; limit 2 | `creek-cloud-grain.spec.ts`, 1280 x 720, High, quiet machine; [implementation notes](../implementation-notes.md) |
| Soft-edge detail over the reference, far sea and towers, and opening | 1.69 and 1.60, and 1.04 and 1.04; limits 1.8 and 1.5 | The same run |
| Moving clouds, soft-edge detail over the held cloud | 1.035 to 1.108 on WebGPU and 1.005 to 1.113 on WebGL2; limit 1.3. The clouds move 1.64 levels from 10 to 12 s | The same run, with the frame and the scene held at time 1 |

Note: `creek-cloud-grain.spec.ts` was removed with the showcase picture tests. The cloud grain rows above keep its measurements as the record of the decision.

How the data was produced: the figures are from the runs that the named records and notes describe. The ground-cover and bounce figures ran at High on WebGPU. The cloud grain ran in the Creek cloud spec at High on both GPU paths.

## Look

The opening view follows the goal picture. A gray-green cliff rises over bright cloud, with raked pale gravel, moss islands, autumn maples and a bronze statue. Sedge lines the banks, the stream clears over pebbles into white water, and both falls drop into the cloud. The wall's foot sinks into the cloud with no outline.

Each hour has its own light. Morning opens under heavy cloud, and midday opens the sky. Golden hour and dusk turn warm and violet, and night turns cool and pale. The blended tufts soften leaf edges. Live bounce takes the blue out of the shade under the trees. Local exposure keeps the sky's color beside the shaded garden.

## Decision

### The garden

- **Land.** The hill rises to the terrace on rock shelves of uneven height. Broken runs of rock line the shelves, and a stair runs between them. The rim rounds down into the wall, and the gravel's raked lines ring each moss island. The lines end at a row of stones, above the creek bed and pool.
- **Cliff and stones.** The cliff is one mesh from the rim into the cloud. It stands in steep pillars with deep cracks and a broken edge. Banks and gravel islands wear dark cut stones in touching groups of sizes, sunk into the ground. Pebbles lie on the bed, and each lip carries its own rock.
- **Water.** One river sheet runs from lip to lip through the water add-on ([D-257](D-257-water-addon.md)). It draws the reflection, the bed, the caustics, the foam map and both falls. The lips share one uneven line with the sheet and the fall rock. The falls keep two draws, with no `forceSinglePass` set, and the owner accepted the one extra shader program. A bow in the spray follows the camera and the sun.
- **Models and plants.** Blender scripts rebuild the garden models, the maples and the pines. The maples and pines carry fuller sprays and shaded pads. Leaf and needle pictures are drawn in code (`foliage.ts`). The garden's small shrubs draw their tufts blended ([D-473](D-473-creek-ground-cover-blend.md)), and the low grass uses clumps of `@null3d/grass` ([D-419](D-419-gpu-grass.md)). Sedge grows on both banks, and wall plants hang in groups on rock that carries them. The trees stand where the concept places them, and rules place the ground cover from one seed. The route keeps clear of every plant.
- **Leaves and air.** `createLeaves` of `@null3d/particles` ([D-517](D-517-settling-leaves.md)) drops leaves from the maples, lays some on the stone steps, and carries floating leaves over the falls. Fireflies, dust motes and mist over the water fill the air. The wind add-on drives the plants, the water, the falls, the air and the sound.

### The light and air

- **Tone curve.** The Creek uses its own AgX tone curve. Its color boost is gentler than the punchy look's, so dark yellows, the moss and the bronze stay inside the screen's range.
- **Air and sky.** The stage sets the Creek's air, height fog and lit fog. Light shafts cross the valley, and finer shafts cover the garden in low views among the trees. The sea of cloud is a field of billows under a far dome. The dome carries the horizon, the evening's violet layer and the sun's glow. The wall's foot fades into the cloud. The star map fills the night, and the stars show through thin cloud.
- **Bounce light.** The garden's baked probe grid counts each crown and shrub as a cloud of small balls (`crowns.ts`). Live bounce then follows the sun, the moon and the sky through the day ([D-507](D-507-live-bounce-light.md)).
- **Exposure and image.** Each mood has its own exposure, and automatic exposure follows the view through every mood. Local exposure opens the shade in soft hours and holds the bright foam; under the open sky, bright places keep their full light. Vignette, sharpening, bloom, ambient occlusion and soft sun shadows run where the preset draws them ([D-508](D-508-soft-sun-shadows.md), [D-511](D-511-local-exposure.md)).
- **Lens.** The lens stays closed for wide views, low over the stream and under the water. It opens only as the camera comes close, and it follows the point in focus, from 77 to 84 seconds of the tour.

### Rulings

- **No cloud shade in the Creek.** The garden floats in and above the sea of cloud, so passing-cloud shade does not belong there. A trial ran in the morning and afternoon only, and is out of the scene in every mood. `scene.setCloudShadows` stays an engine feature. The Island uses it ([D-513](D-513-cloud-shadows.md), [D-515](D-515-sky-light-under-clouds.md)).
- **No motion blur.** The owner ruled out motion blur in the Creek and the Island, and keeps one small demo for it ([D-502](D-502-motion-blur.md)).
- **Focus blur only close.** The tour opens the lens by itself only on close shots. Wide views stay sharp.
- **Day and night.** A set sun or moon is neither visible nor a light. A full cloud cover closes the sky. The look follows the hour, not the nearest fixed mood.
- **Steady picture and loading.** Temporal smoothing stays off by default. The demo waits for its scene before it shows any part of it.

## Consequences

- The scene lives in `examples/showcase/creek/`. Its tests hold the land, cliff, stones, water lips, plants, leaves, light, lens, route and air. Browser specs `creek-*.spec.ts` hold the moving scenes, sky and horizon. The cloud grain spec was removed with the showcase picture tests.
- `tools/samples/blender/creek.py` and `creek_tripo.py` build the models, and the sample content pins their files and the surface scans. The model scripts and the sample files are reviewed like code.
- `.dev/examples.md` describes the garden, its parts and its rules. The picture references of the Creek are drawn again for the new look.
- [D-473](D-473-creek-ground-cover-blend.md), [D-507](D-507-live-bounce-light.md), [D-511](D-511-local-exposure.md), [D-513](D-513-cloud-shadows.md), [D-515](D-515-sky-light-under-clouds.md) and [D-517](D-517-settling-leaves.md) hold the figures of the shared techniques. `.dev/implementation-notes.md` holds the cloud grain, wall fade and low-sun cloud notes.
- The dome under the horizon has one light for the far sea in every direction and from every height, the mean from the widest view. In the hour after sunrise it is up to 10% brighter than the marched sea from 3 meters, and 7% from the widest view. From 100 meters it is 5% to 8% darker. No line shows, since the sea melts into it over a wide band. `cloud-edge.test.ts` holds these bounds.
- Two cloud limits stay open in [gaps](../gaps.md). The near spray draws up to 30 levels too dark. A thin line also marks the near billow against the mist at the west wall. No workaround.
