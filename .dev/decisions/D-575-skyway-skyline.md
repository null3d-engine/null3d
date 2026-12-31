# D-575: Skyway's skyline is a plan of boxes

Status: decided. Built: `examples/showcase/skyway/skyline.ts`, which plans it, and `rooftops.ts`, which draws it.

Summary: The towers get setbacks, roof edges, machines, neon and blade signs, the streets get covered bridges, and the city runs on past the streets that a visitor can reach. All of it is boxes in instance batches, planned from the city plan and the camera's route. No bridge stands near the route or the sky lanes, the roaming cars fly over or under each one, and tests hold that.

## Question

The towers were bare boxes with flat, empty roofs, and the city stopped at an edge that the opening view shows. What gives the skyline its shape for the least frame time?

## Rule

- The camera's route, the lanes and the roaming cars keep their room (D-170).
- Each part can be left out by `?without=`, so a measurement times it alone: `roofs`, `outer`, `neon`, `bridges`, `shadows`, `trails`, `sparks` and `lit`.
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

## Cost

Not measured on a real GPU. Every part draws on every preset, since a preset that dropped one would change the skyline that the route shows; the presets scale the soft shadow samples and the motion blur samples alone. The switches above time each part.

## Checked by

`skyline.test.ts` checks the room round each bridge, the setbacks, the signs over the pavements and flies the driven car, its camera and the roaming cars past them. The scene has no picture test ([Image tests](../image-tests.md)).
