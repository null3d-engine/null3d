# D-570: Particles that take the scene's light, at the corners of their quads

Status: decided. Built: the lit builds of the particle templates, on every GPU path.

Summary: A particle system with `lit: true` takes the sun with the shadow map's read, the clouds' shade and the far hills' shadow, the sky, the light probes and its strongest lamps. The vertex shader works the light out at each corner of a quad, so a lit pixel costs what an unlit one costs. The processor picks up to eight lamps for each system, because a vertex shader may read no storage buffer in WebGPU's compatibility mode.

## Question

Mist, spray and smoke must glow in the light and go dark in shade. Where does the light get worked out, and how do the scene's lamps reach that place on every GPU path?

## Rule

- One look on WebGPU, compatibility mode and WebGL2 (design principle 9).
- A scene without a lit system pays nothing: no download, no bind group, no buffer and no work in a frame (design principle 8).
- Particles are wide see-through layers that lie over each other, so the cost of a pixel counts many times. Light adds nothing to it.
- The better look decides (AGENTS.md, hard rule 40).

## Options

| Where the light is worked out | What it gives | Verdict |
| --- | --- | --- |
| Each pixel | Shadow edges inside one particle | Rejected. Each layer of smoke would read the shadow map, the probes and the lamps again |
| Each corner of the quad, in the vertex shader | A lit side, a shaded side, and a change of shadow across the quad | Chosen |
| Once for each particle | One flat color for each quad | Rejected. It costs the same reads as the corners, since each vertex runs its own shader, and it has no lit side |
| The lit grid of the volumetric fog | The same light as the air | Rejected as the only source. It exists only in scenes with that fog, and its cells are wide |

| How the lamps arrive | Verdict |
| --- | --- |
| The clustered light list that surfaces read | Rejected. It is a storage buffer on WebGPU, and compatibility mode allows none in a vertex shader |
| A copy of that list in a texture | Rejected. The GPU fills the list, so each frame would pay for a copy pass |
| The strongest lamps of each system, picked by the processor and written beside the system's matrix | Chosen. The lamps of a view are on the processor already |

## How the light adds up

A particle is a puff of small drops, not a solid surface. Each light scatters toward the camera by `E / 4π × phase × (1 + roundness × n·l)`:

- `E` is the light that arrives. The phase is Henyey and Greenstein's, which the fog uses too, with `scattering` as its share forward. Mist in front of the sun glows.
- `n` is the normal of a ball that fills the quad. Its part across the view equals the place on the quad, so it is a linear function already. Its part toward the camera takes its mean over the disc, two thirds. `n·l` of a far light is then linear too, so the interpolation between the corners is exact, and the seam between the quad's two triangles does not show. A lamp close by and a shadow's edge are not linear, and they blend across the quad.

  The corner normal is the shared middle plus the corner's side across the quad. The middle is two thirds of the way to the camera. At a corner the side has length √2. There the normal is about 1.56 long and tilts up to about 65 degrees from the way to the camera. Light on that side reaches the corner more strongly than a unit normal would. At the far corner the normal points away from the light, and the fragment shader ends the light at zero there.
- With `roundness` 0 a particle scatters as the fog does, so it matches the air. With 1 it has a full lit side and a dark side. With an even phase, the mean over all directions is the same for each value, so the setting moves light and adds none.

  A phase that sends light forward favors the lights behind the particle, whose dark side the camera sees. There a round particle is darker: at its middle, by the share `2/3 × roundness × scattering`.

The sky, the ambient light and the probe grid give their irradiance at `n`, mixed by `roundness` with the mean of both sides.

The sun's shadow takes four texels from the first cascade that holds the corner. It blends no two cascades. The vertex stage loads the four texels one by one on both GPU paths, since a gather is a fragment shader operation. The clouds' shade and the far hills' shadow come from `sun_soft_sky`, the same function that shades a surface: the clouds' map there blends its texels with the cubic B-spline that a surface reads, and the height map's trace shades a corner past the last cascade where the scene sets a height map.

## Picking the lamps

For each system and each view, the processor weighs each point and spot light of the view. The weight is the light's brightness at the nearest place of the system's bounding sphere, times its size on the screen. The eight strongest stay, each with its whole light. When more than eight reach the system, a lamp that takes a place fades in over 16 frames, and the one that it replaces fades out first. A lamp in the list weighs a quarter more, so two lamps of about the same weight do not trade places.

A fade by weight, with no memory of the frame before, was rejected. It must take the weakest lamp of the list to no light where the ninth reaches the same weight. Nine equal lamps then all go out.

## Look

The corners look better than one color for each particle: the lit side is what makes smoke read as a volume. A light for each pixel would look the same but for a sharp shadow edge that crosses one large particle.

## Limits

- Lamps take no shadow read, so a lamp lights particles behind a wall in its range.
- Area lights and a spot light's projected image do not reach particles.
- A shadow edge that crosses one large particle is as soft as the particle is wide. Smaller particles show it more sharply.
- A particle reads the cascades alone. The hero tile and the blend between two cascades do not reach it. Far hills shade a particle through the height map, as they shade a surface.
- A tinted shadow stays gray on a particle, as it does on the fog and the light shafts: the particle reads the shadow map as visibility alone (D-548).
- At `roundness` 0 the sky's quadratic spherical-harmonic band still varies with the corner normal, as the probe grid does, because an even average of the two sides keeps them. A quad can then vary a little across its corners. Its two triangles can differ along the diagonal. The sun, fill, ambient and lamp terms are exact there.

## Consequences

- Two templates, `particle_lit` and `particle_lit_map`, load on the first lit system.
- Their frame group is a layout of its own, whose textures the vertex stage reads. The surfaces' frame layout keeps its visibility, so no other pipeline changes.
- No figure here is a measurement of GPU time. A real GPU has not timed it.
