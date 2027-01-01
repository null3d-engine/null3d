# Weather

An example add-on for rain: the rain that falls, water on the ground, drops on a car's glass, and
the link to the particles add-on for the splashes and steam that rain makes. It adds the water to a
surface that a scene already draws, so the scene keeps its own material, its maps and its paint.

## The rain itself

`createRain(ctx, options)` draws the falling rain: streaks in a box of air that follows the camera.
Each drop is two crossed strips, and the whole box is one mesh. A vertex offset drops every streak
from the clock, each at its own pace and with a little wind, so the sketch moves no vertex. Skyway's
streets and the Creek garden's storm share it.

```ts
import { createRain } from '../../addons/weather/index';

const rain = createRain(ctx, { layers: EFFECT_LAYER });
// In each frame, after the camera moves:
rain.follow(camera);
// A storm, a shelter and a switch:
rain.setStrength(1.6);
rain.shelter(canopyPlace, [1.2, 0.8, 2.1]);
rain.setVisible(false);
```

| Option | Default | What it sets |
| --- | --- | --- |
| `layers` | Layer 0 | The layers that the rain draws on. A scene's effect layer keeps it out of a ray for solid objects and a reflection |
| `color` | A cool gray blue, `[0.34, 0.42, 0.55]` | The light that the streaks give off, as a linear color. The streaks are not lit, so a scene gives them its light |
| `streaks` | 4,800 | The streaks in the box of air |
| `reach` | 62 | How far the box reaches either side of the camera, in meters. The box is 58 m tall |
| `seed` | 19 | The seed of the streaks' places and paces. It seeds the engine's shared random numbers |
| `roofs` | None | The roofs that no rain falls under, as rectangles with the height of their tops |

The rain fades out within 0.8 m of the camera, so no drop draws a bar across the lens. `shelter`
keeps it out of an ellipsoid, such as a car's glass bubble: the ellipsoid's middle and heading as
x, y, z and yaw, and its half axes. The rain casts no shadows and takes no fog.

`roofs` keeps the rain out from under bridges, awnings and halls:

```ts
const rain = createRain(ctx, {
	roofs: [{ x: 0, z: -12, width: 34, depth: 8, top: 142 }],
});
```

Each roof is a rectangle along the world's x and z axes. Everything below its `top` is dry, down to
the ground, and rain still falls above it. A roof that stands at another angle needs a few
rectangles. `follow` takes the four roofs nearest the middle of the 32 m square of ground under the
camera, from a table that the start makes, so a scene can list as many as it has. Read `follow`'s
place late enough that the camera has moved. The roofs do not move, and the wet ground and the
splashes under a roof stay as the scene sets them.

`nearestTable(rectangles)` makes that table of the four nearest rectangles for each square, with
`NearestTable` as its type. A scene that checks its own objects against the roofs, as Skyway's hover
car does at the bridges, looks up the rectangles near a place with `at(x, z)` and reads their
indexes from `indexes`. The four are the nearest to the middle of the square, so a rectangle that
reaches a camera off the square's middle can be the fifth.

The splashes and the steam come from `@null3d/particles`, which this add-on wraps in two small
calls. The rain demo draws its streaks another way, with the core's draw from a vertex count
(`scene.createVertexDraw`).

## The wet surface

A scene's material owns its surface function. The add-on's water is one WGSL block that the surface
copies into its own file and calls at its end. The shader build resolves the engine's library and the modules that a project
lists in the plugin's `shaders.modules` option, and no module of an add-on. `wet.wgsl` holds the
canonical block between the markers `// <wet-surface>` and `// </wet-surface>`, and `wet.test.ts`
fails when any copy is edited alone. The wind add-on shares its field block the same way.

Copy the block into the material's WGSL after its own functions, then make the surface call it.
The material also declares the mirror texture and the three setting vectors, and imports the two
library items the block uses:

```wgsl
#import null3d::noise::{value2}
#import null3d::reflection::{rippled_reflection}

struct Uniforms {
    // The scene's own values, then the add-on's three vectors.
    wet0: vec4f,
    wet1: vec4f,
    wet2: vec4f,
}

var wetMirror: texture_2d<f32>;

// <wet-surface>
// ... the block copied from wet.wgsl ...
// </wet-surface>

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // The scene's own look: its maps, its paint, its lane markings.
    // `depth` is the water depth: from the scene's map, or from wet_noise_depth.
    let depth = wet_noise_depth(input.worldPosition.xz, 16.0);
    return wet_surface(s, input, depth, material.wet0, material.wet1, material.wet2);
}
```

The block's settings are three vectors of four numbers:

| Vector | Numbers |
| --- | --- |
| `wet0` | The puddle coverage, the edge's softness, the ripple cell in meters, and the ripples a cell shows a second |
| `wet1` | How dark the water turns the surface, the planar mirror's share, the water's roughness, and how far the rings bend the normal |
| `wet2` | The time, the rain's strength, the asphalt grain's scale, and the planar mirror's share on the wet asphalt between the puddles |

A scene starts them from `createWetSurface` and passes them to the material:

```ts
import { createWetSurface } from '../../addons/weather/index';

const wet = createWetSurface(ctx, {
  coverage: 0.55,
  reflection: { scale: 0.5 },   // a planar pass; leave it out to reflect from the screen
});
const street = ctx.materials.shader({
  wgsl: streetWgsl,             // holds the block copy and the call
  uniforms: { ...wet.uniforms },
  textures: { wetMirror: wet.textures.wetMirror },
});
// In each frame, after the scene's own updates:
wet.update(street, time.now);
```

- `createWetSurface` makes the planar reflection pass when `reflection` is given, at a share of the
  render size and a cadence that follows the quality preset: every other frame on Low and Medium,
  every frame above. On a scene without a planar pass the block leaves the mirror to the engine's
  screen-space reflections, and the add-on binds a black stand-in texture.
- `update` writes the frame's time and the look into the material's three vectors, and draws the
  reflection in its turn. It allocates nothing.
- `set` changes the look, such as the rain's strength. `pause` stops the reflection while its
  surface is not drawn, for a cost page that compares two materials.
- `depth` is the scene's own water depth, from 0 for dry ground to 1 for deep water. A scene with a
  puddle map passes its value. A scene without one calls `wet_noise_depth` with the puddles' width
  in meters.
- `createWetGround` makes the add-on's own plain wet ground for a demo or a test that has no
  material of its own.

### Wetness on standard materials

For standard materials there is no block to copy: `createWetSurface` gives the look's standard wetness, which darkens porous surfaces, lowers their roughness without raising it and draws a waterline at a world height. Call `wet.apply(material, { waterLevel, band })` when the scene sets the material up and again after `wet.set` changes the rain or darkening. Rain is the wet amount and `darken` is the porosity; pass `porosity: 0` for bare metal, glass or a glazed surface so the film glosses it without darkening it.

```ts
const wet = createWetSurface(ctx);
const stone = ctx.materials.standard({ map: stoneMap, roughness: 0.9 });
wet.apply(stone, { waterLevel: 0, band: 1.5 });
// When the rain changes:
wet.set({ rain: 0.4 });
wet.apply(stone, { waterLevel: 0, band: 1.5 });
```

## Windshield drops

`createWindshield` puts a blended overlay on a car's canopy: beads of water that slide and leave
trails, and an optional wiper that clears them and lets them grow back. The overlay is its own
surface, so the canopy's paint and reflections stay under it.

```ts
import { createWindshield } from '../../addons/weather/index';
import { vehicleCanopy } from '../../addons/traffic-lanes/index';

const shield = createWindshield(ctx, {
  mesh: vehicleCanopy(ctx),      // the canopy of the traffic-lanes hull
  parent: carBody,
  wiper: { every: 7, duration: 0.9 },
});
// In each frame:
shield.update(time.now);
```

`vehicleCanopy` builds the default traffic-lanes vehicle's canopy with texture coordinates across
each face. A scene with another car gives the mesh of its own glass. `setRain` fades the drops to a
dry glass at 0, and `setVisible` turns them off.

## Splashes and steam

`createSplashes` and `createSteam` are small systems over `@null3d/particles`. The splashes are a
crown of water made in code, emitted in bursts where drops land on a patch. The steam is the
particles add-on's smoke puff, lit and drifting.

```ts
const spray = await createSplashes(ctx, { parent: car, position: [0, 2.4, 0] });
const vapour = await createSteam(ctx, { parent: car, position: [0, 1.2, -4.4] });
// In the late update, where every object's world place is this frame's:
spray.update();
vapour.update();
```

Each call returns the particle system, `setVisible` and `setRate`. A scene that computes its own
spray uses the particles add-on directly; these two only save the setup.

`lit: true` makes both take the scene's light: spray shines in a headlight and stays dark away from
it, and steam glows in front of a lamp. Without it they draw in their plain colors.

## Cost

The wet surface costs the ground pixels that it draws: two noise reads for the depth where a scene
uses `wet_noise_depth`, one hash for the ripple cell, and the mirror read where a planar pass is
bound. A scene reflects from the screen instead pays nothing extra for the water, since the engine's
screen-space reflections already run. The planar pass costs what any reflection pass costs, at the
share of the render size and the cadence its preset gives it.

The cost page and its spec are `tests/pages/weather-cost.ts` and `tests/image/weather-cost.spec.ts`.
The page times a plain ground against the wet ground, and the wet ground against the same ground
with the planar mirror, in turns. The figures per GPU path and preset are in
[the run file](../../../.dev/tested-devices/macbook-pro-m3-max-chrome/20261030-120731-weather-cost.md).

On an Apple M3 Max with Chrome 156 at 1920 by 1080, the wet surface added 0.568 ms of GPU time on
WebGPU at Low, 0.576 ms on compatibility and 0.559 ms on WebGL2. The three agree within 0.02 ms, so
the water's cost is the shader's own work rather than the path's. At Medium and above the run's
variation hides it.

The planar mirror was small on WebGPU and compatibility. On WebGL2 its CPU cost held at about
0.6 ms at every preset, and its GPU cost was 3.2 to 4.1 ms at Medium and above. At Low the GPU cost
is not firm: the two readings gave 0.83 and 1.59 ms, and the first sits beside WebGPU's 0.68 ms at
the same preset. No row moved a frame interval.

The windshield is one blended draw of the canopy's own triangles, and the splashes and steam are
particle buffers of the sizes their calls name. The falling rain is one blended, additive mesh of
the streaks' strips, 19,200 triangles at the default count, and its vertex offset is the only work
in a frame. Its cost is the screen area that its streaks cover.

## Limits

- The surface faces up, as a road, a floor or a roof does. The block bends the normal toward up.
- The block samples the planar mirror in the surface function. A material that declares an alpha
  mask runs its surface function in the shadow caster too, so keep the wet readers opaque.
- A custom material samples at most six textures of its own. A scene that already uses six has no
  room for `wetMirror`.
- A planar reflection pass once stopped the frame on WebGL2 when its view drew a particle system
  beside a blended mesh. The engine fault is fixed, so leaving the
  particles in the mirror is safe. `createSplashes` and `createSteam` still take `layers`, and a
  scene that leaves them out sets the layer on both the particles and the pass, while the camera's
  layers keep drawing them. The weather cost page and its picture test keep the split until their
  pictures are drawn again.
- A pass switch reaches the frame after the call (`render.setPassEnabled`). A scene that switched
  its pass and then held a single frame showed no mirror in it, with no error to say so. The
  add-on therefore switches its pass on at the first update and one update before each draw, and a
  picture test of a scene with a cadenced pass must let the pass draw once before it captures.
- The plan: the reader copies the block. An edited copy fails `wet.test.ts` until it is copied
  again from `wet.wgsl`.
- Eight of the pictures that this add-on moves are owed to a CI picture run: the weather test's
  three tiers, the Skyway demo's three (its ground is wet now) and the night town comparison's two
  (its street draws rain). The weather test's three are missing, so `bun run limits` fails until
  they are drawn. The other five exist but are stale, and so does the comparison's Linux WebGL2
  device reference, which the device tolerance of half a per cent leaves probably passing.
- The drops and the reflections need both GPU paths, as the rest of the engine does.

## Licence

MIT OR Apache-2.0. The engine's two licence files at the repository root hold the terms.
