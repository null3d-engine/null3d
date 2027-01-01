# D-575: Skyway's skyline is a plan of boxes

Status: decided. Built: `examples/showcase/skyway/skyline.ts`, which plans it, `rooftops.ts`, which draws it, and the scene's air, wetness, lamps and marks in `sketch.ts`, `city.ts`, `facades.ts`, `hero.ts` and `wet.ts`.

Summary: The towers get setbacks, roof edges, machines, neon and blade signs, the streets get covered bridges, and the city runs on past the streets that a visitor can reach. All of it is boxes in instance batches, planned from the city plan and the camera's route. No bridge stands near the route or the sky lanes, the roaming cars fly over or under each one, and tests hold that.

## Question

The towers were bare boxes with flat, empty roofs, and the city stopped at an edge that the opening view shows. What gives the skyline its shape for the least frame time?

## Rule

- The camera's route, the lanes and the roaming cars keep their room (D-170).
- Each part can be left out by `?without=`, so a measurement times it alone: `roofs`, `outer`, `neon`, `bridges`, `shadows`, `trails`, `sparks`, `lit`, `stains`, `masks`, `softlamps` and `mist`.
- The scene stays made in code, with no model files.

## Options

| Option | Verdict |
| --- | --- |
| Boxes in a few instance batches | Chosen. The plan is about 10,000 boxes of steel, 1,632 far towers and 494 setbacks in a handful of draws |
| Modeled roofs from files | Rejected. They add a download, and the camera passes far above most of them |
| Taller, thinner towers in the plan itself | Rejected. The route and its tests stand on the plan's heights |

## The bridges

A bridge hangs half way between two levels of the sky lanes, and over the tallest flight of the roaming cars: 142 m over the streets along z, and 130 m over those along x. It hangs between two lift towers, which stand on the pavements, away from the street lamps, and rise 7 m over the hall. Few towers beside a street reach that height, so a bridge that ended at a tower's wall would have been rare. The plan drops each bridge that comes within 9 m of the camera's route. The camera still passes under several, and the rain stops over it there ([D-574](D-574-rain-under-roofs.md)).

A car that the user drives climbs over a bridge or sinks under it on a ramp of 24 m, and its camera takes the car's side. The roaming cars do the same. The lift towers stop no car.

## The far walls

A wall seen along its length packed its windows into a flat beige sheet, because its pattern faded on both axes at once. The facade add-on now fades each axis on its own, so such a wall keeps bands of lit floors. The bands hold the same light as the average.

## Shadows and finish

The sun casts shadows out to 700 m in three cascades, and the walls take a paler color by day. The sun's angular size is 0.0093 radians, so an edge is sharp at a wall's foot and soft far from its caster. The preset's soft shadow samples set the cost, and the quality control lowers them while the scene runs when the frame rate needs it. `?without=shadows` leaves the shadows out.

Motion blur runs with a shutter of 0.5 sixtieths of a second, so the traffic smears along its path; the preset's motion blur samples set the cost. Local exposure keeps a canyon's shade and the signs above it in one picture: the dark places keep 0.85 of their distance from middle gray by day and 0.7 by night, and the bright places keep 1 by day and 0.85 by night, moving with the city's lamp share. It has no quality setting and runs on every preset.

## Haze, wetness, lamps, stains and masks

- **The fog takes the sky's color by direction.** The stage sets `skyFog`, so the fog without a color meets the clear sky's gradient at every height, and far towers fade into the sky behind them. `aerialPerspective` is 2, twice the real air's scattering on towers and kiosks, which gives depth over the few hundred meters between them. The fog density is 0.0032, with a haze factor of 0.7 at Midday to 1.3 at Dusk. The lit fog stays on, and the fog and its shafts start on, as every showcase's air does; `?fog=off` and `?shafts=off` clear them for a measurement. The background keeps its own fog at 0, so the sky overhead stays clear and the horizon over the ground meets it through the fog's own sky color.
- **Rain wets the walls and roads alike.** `wet.ts` holds the weather add-on's wetness for the scene. The ground's own surface function keeps its plan and paint, takes the add-on's water with rings only where the puddles stand, and shows no planar mirror because the screen reflects the city. The towers, roof steel, bridge casings, lamp steel, hero paint and hoops take the add-on's standard wetness, which darkens and glosses a surface after its own shader returns. The walls use porosity 0.35 and roughness 0.2, the steel 0.45 and 0.2, the hero's paint 0.12 and 0.14, and the storm raises the rain from 0.85 to 1 and wets every material again.
- **Soft lamps.** Twelve street lamps, three on each of the route's four streets, split their light: the point light keeps 74% and a shadowed spot light beside it takes 26%, in a 1.5-radian cone with 0.05 penumbra and an angular size of 0.08. The lamp posts and arms cast shadows, so a post's shadow is sharp at its foot and wide at the road. The preset's shadow tile budget picks which of the twelve draw: four tiles on Low, eight on Medium, sixteen on High and twenty-four on Ultra, so phones draw fewer and the preset's soft shadow samples set the edge's cost.
- **Local mist in the canyons.** Four boxes of local mist stand low over the route's streets, two with noise and drift and two smooth. They join the lit fog, so the street lamps and the searchlights scatter in them and they dim what lies behind them. They draw only where the lit fog reaches and on presets that draw it.
- **Stains on the roads.** Two instance batches of decal boxes lay 21 stains on the road along the route: dark oil with a sheen and bluer rain water in the dips. Each is a `'stain'` decal with a blotch map made in code, so it darkens the road and lays its gloss film over it without covering the paint. They mark the opaque ground and towers alone, since no car flies low enough to enter their boxes.
- **Surface masks on the steel.** The lamp posts and arms take a 32-texel surface mask made in code: open faces, flat curvature, patchy porosity and full lowness, with rust 0.55, dirt 0.45, wear 0.3 and moss 0.05. It fills the occlusion map slot and adds no texture unit.

## The lowest quality tier

A tablet with 4 GB of memory starts at Low in the lowest quality tier, and D-550 rule 6 says the scenes lighten there. Skyway did not: the small-tablet plan on a Galaxy Tab A9 Plus measured 8.0 fps and 129.8 MiB on WebGPU and 7.45 fps on WebGL2, against the plan's 10 fps and 128 MiB limits. D-550 recorded Skyway at 13.6 fps and 83 MiB on WebGPU and 17.2 fps and 90 MiB on WebGL2 before the second pass. The tier now cuts what the second pass added, and the four presets keep their look:

- **The air goes clear and dry.** At a tier start the stage hides the fog before its first mood, so no fog is written and the `fog_volume` shader family is never asked for. The fog is off, its aerial perspective is 0, and the four boxes of local mist are left out. The scene keeps the visitor's fog and shaft wishes, shows those switches off in the HUD while the tier lasts, and gives them back when it leaves.
- **The wet surfaces go dry.** The rain on the wet look is 0, so the ground's surface function returns before its water noise, rain rings and car-mirror read. The walls, roof steel, bridge casings, lamp steel and hero car take a wetness of 0. A tier start leaves the hero car's reflection pass unmade, so it asks for no `views` shaders; a live tier entry switches the pass off while its target stays bound to the ground.
- **The soft lamps stop casting.** At a tier start the twelve shadowed spot lights are made with no shadows and no light, hidden from the light clusters, and their point lights keep the whole lamp's strength, so no shadow tile atlas is made for them. A live tier entry turns their shadows and light off, hides them, and raises the point lights' share. The street-lamp posts and arms cast no sun shadow either.
- **The road stains, the steel mask rules and the dark edges go.** A tier start makes no stain decal materials or batches, so it asks for no `decals` shaders; the stains are made on the first frame outside the tier. The lamp steel keeps its mask texture for occlusion with every rule amount at zero, so the `surface_masks` part is asked only when the rules return on a tier exit. The sun's angular size is 0, so its shadows have hard edges. The sun's shadows stay on, as D-550 rule 4 and D-472 require.
- **The tier's post effects stop.** The motion blur and the local exposure leave the frame: their passes and the gather's six taps go, and the local exposure's three small steps and its read in the final pass go. The skyline cuts, the traffic cap and the wall shadows below give the larger part of the frame time. Both effects return when the tier leaves.
- **The skyline draws the city's own towers alone.** The far towers, the towers' setbacks, the roofs' steel, the neon tubes, the blade signs and the bridges with their plates and lift towers leave the scene. The city's own towers, their masts and their beacons stay, and still shade the canyons and hide the edge the route flies past. The masts and beacons stand on the drawn towers' roofs in the tier, not on the cut setbacks' crowns, and return to the crowns when the tier leaves.
- **The lanes carry less traffic.** The tier caps the traffic at 600 cars and uses the light hull on every preset, while the HUD keeps the count that the preset and the visitor asked for. The traffic control returns the asked-for count when the tier leaves.
- **The walls cost less shadow.** The sun's shadow distance falls from 700 m to 260 m in the tier, and the walls take no sun shadow there; the streets and the hero car still do. The sun's shadows stay on, and the shadow switch still turns them off.
- **The air particles leave.** The hero car's engine trails and the broken sign's sparks are hidden in the tier, and return when it leaves.
- **The weather particles wait.** A tier start makes no rain, splashes or vapour, and no trails or sparks, so no particle shaders or pipelines load for them. They are made the first time the tier leaves and the weather shows; the HUD shows the rain switch off in the tier and keeps the visitor's wish for later.
- **The screen-space reflections and the lens marks leave.** The tier turns the screen-space reflections off, so the SSR steps, their pipelines and the opaque-colour copy that they alone read go; the depth prepass stays because ambient occlusion uses it on both paths. The lens kit's fringes, streak, grain and speed smear are 0, so its full-screen effect pass and pipeline go. The grade, sharpening and vignette stay. Both return when the tier leaves.
- **The sun keeps one cascade.** The sun casts its shadows through a single near cascade of 260 m in the tier instead of three cascades of 700 m. This drops two shadow cascades' draws and two-thirds of the sun shadow map's layers. The sun's shadows stay on, as D-550 rule 4 requires.
- **The roof detail is not made.** A tier start builds no roof steel, neon, blade signs or bridge detail batches, and does not paint the blade signs' word atlas or make those materials. They are built when the tier leaves. The tier also skips the dry ground's wet-surface uniform writes each frame; a live tier entry writes the dry values once at time 0 first, so the early-out takes effect and no stopped mirror image is read.

The cuts switch on and off with `quality.governor.lowest`, through `quality.onChange`, so a page that enters or leaves the tier during play follows them; the handler re-posts the HUD and fits the skyline and lamps. The switches follow the shared stage's new `setAerialPerspective` and `setVolumes` calls, the scene's own fit methods, and the engine's new gate that asks for the `surface_masks` part on the first nonzero mask amount.

On the tablet's Low start, `fogSlices` is 0, so the fog volume and its shafts never drew there; `softShadowSamples` is 0, so the soft-sun join was already held. Those cuts matter when the tier is entered live from a higher preset. The frame-time gain at Low rests on the motion blur and local exposure passes, the spot shadow tiles and their passes, the wet ground and material shaders, the stain and mask-rule shaders, the disabled mirror pass, the set-back and roof detail, the traffic cap, the reduced shadow work, and the lamp posts' shadow casters.

On a MacBook Pro M3 Max, at the tablet's canvas (800 by 1112, render scale 0.333, `governor=off`, `preset=low`, `tier=lowest`), the tier's frame took 2.07 ms of GPU time on WebGPU and 2.43 ms on WebGL2 with 83 and 74 draw calls before the further cuts, against 6.0 ms and 9.4 ms for Low outside the tier. After the further cuts of `0de1f3d1d0` it took 1.31 ms and 1.56 ms: 34 draw calls on both paths, with 26 first-frame pipelines on WebGPU and 21 on WebGL2 on macOS. GPU texture bytes fell from 76.1 to 47.1 MB on WebGPU and from 90.0 to 55.6 MB on WebGL2, and buffer bytes from 18.5 to 10.7 MB and 11.2 to 7.4 MB. The runner's tablet run at `0de1f3d1d0` confirmed the new cuts: 15.67 and 16.89 fps at 54.8 and 59.9 MiB, with 29 and 21 first-frame pipelines against 46 and 57 at `c81a9d5ba9`.

The tier's flight and rain still keep off the cut geometry: the hero's collision and the roaming cars' avoid list include the setbacks and bridges, and the rain still keeps its bridge roofs. Only Manual drive above the base roofs can reach that gap, since the Auto route is clear of bridges by plan.

The Low shadow tile atlas is one allocation the tier no longer makes: four tiles of 512² depth, 32 bits each, 4 MiB, beside the dropped tower and roof-steel rows; after the tier-start fix a tier start also leaves the hero car's mirror target unmade. The single sun cascade drops two of Low's three shadow-map layers, and the unmade roof detail leaves its word atlas and batches off the GPU.

| Skyway on the Galaxy Tab A9 Plus | WebGPU | WebGL2 |
| --- | --- | --- |
| Before the tier cuts, at `1546c563cb`: frames a second | 8.0 | 7.45 |
| Before the tier cuts, at `1546c563cb`: GPU memory | 129.8 MiB | 123.7 MiB |
| After the tier cuts, at `c93d39ec4a`: frames a second | 9.14 | 7.41 |
| After the tier cuts, at `c93d39ec4a`: GPU memory | 120.8 MiB | 115.8 MiB |
| After the tier-start fix, at `73280f8b8e`: frames a second | 8.41 | 8.08 |
| After the tier-start fix, at `73280f8b8e`: GPU memory | 117.3 MiB | 114.2 MiB |
| After the skyline and traffic cuts, at `c81a9d5ba9`: frames a second | 14.14 | 13.81 |
| After the skyline and traffic cuts, at `c81a9d5ba9`: GPU memory | 90.6 MiB | 96.3 MiB |
| After the final cuts, at `0de1f3d1d0`: frames a second | 15.67 | 16.89 |
| After the final cuts, at `0de1f3d1d0`: GPU memory | 54.8 MiB | 59.9 MiB |
| D-550's figure before the second pass, at `3f2ddf2ed9` | 13.6 fps, 83 MiB | 17.2 fps, 90 MiB |
| Plan limits | 10 fps, 128 MiB | 10 fps, 128 MiB |

The runner recorded the first after session at `c93d39ec4a` with the first tier cuts of `a2508757a1`, and the tier-start fix session at `73280f8b8e` with 57 WebGPU pipelines and 67 WebGL2 pipelines built for the first frame, and first frames at 31.0 s and 35.4 s. The runner's baseline main run drew Skyway at 12.65 and 14.31 fps in 74.9 and 83.5 MiB, with 38 and 42 first-frame pipelines. A later session at `c81a9d5ba9`, with the motion blur, local exposure, set-back, roof detail, traffic cap and shadow cuts above, passed both limits on both paths: 14.14 fps at 90.6 MiB on WebGPU and 13.81 fps at 96.3 MiB on WebGL2. Its first frames took 29.4 s and 26.3 s with 46 and 57 pipelines, still 8.5 s and 5.2 s longer than main's. The session at `0de1f3d1d0`, with the disabled reflections and lens marks, deferred particles, single shadow cascade and unmade roof detail above, passed both limits too: 15.67 fps at 54.8 MiB on WebGPU and 16.89 fps at 59.9 MiB on WebGL2, with first frames at 22.1 s and 22.6 s and 29 and 21 pipelines. Its first frames come 1.2 s and 1.5 s later than main's, and its memory is 20.1 and 23.6 MiB below main's. The plan's limits and D-550's figures stay as they are. <!-- outside date --> `tools/showcase-limits.json` was measured again on 2027-01-01 with `bun tools/showcase-limits.ts --demo skyway` on the tree of `1bacf43ad4`: Low, Medium and High gave the same four costs as the `1546c563cb` record, so only the file hash changed, to `63d0c2095d01044e`; the tier cuts apply only in the lowest tier and leave the preset scenes unchanged.

## Techniques left out of Skyway, and why

- **Tinted shadows.** A live `shadowTransmission` color stops screen-space reflections in every frame that draws a shadow (D-548), because the tint map shares their binding. Skyway's wet road reads the screen throughout the whole route, and its signs, windows and neon are emissive tubes rather than glass that lets light through. A tinted pane would trade the city's main reflection for a small mark on one wall, so Skyway sets no tint.
- **Far sun shadows from a height map.** The height map holds terrain; Skyway's ground is a flat plane and its far shadows come from towers, which the map cannot hold. The sun's three cascades at 700 m already cover the canyons and the towers along the route.
- **Baked lamp light in a probe grid.** A probe grid is one box. The route spans about 1.4 km of city, and a spacing that resolves a street across that box needs tens of thousands of probes, both as a file and as a bake at the start. The wet road's screen-space bounce and the lamps' direct light carry the city at the distances the camera flies, so Skyway sets no grid.

## Cost

The runner measured the whole scene at High on an Apple M3 Max: about 45 to 47 frames a second at the route's opening, 24 to 29 ms of GPU time a frame, and the `?without=` parts each inside the run-to-run spread. Every part draws on every preset outside the lowest quality tier, since a preset that dropped one would change the skyline that the route shows; the presets scale the soft shadow samples, the motion blur samples and the shadow tiles alone, and the lowest tier cuts the second pass's parts as above. The switches above time each part, and the route check measures the whole scene.

## Checked by

`skyline.test.ts` checks the room round each bridge, the setbacks, the signs over the pavements and flies the driven car, its camera and the roaming cars past them. The scene has no picture test ([Image tests](../image-tests.md)).
