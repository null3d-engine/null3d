# Ground marks

An example add-on for soft ground: the soles of feet and the tires of wheels press into snow, sand or
mud, push up a rim beside them, and stay until they heal. The scene keeps its own ground material,
which reads a map of the marks.

## Its calls

`createGroundMarks(ctx, options)` makes the map of one square of ground. The sketch says where a foot
lands and where a wheel stands, and calls `update` once a frame:

```ts
import { createGroundMarks } from './addons/ground-marks';

const marks = createGroundMarks(ctx, { center: [0, 0], size: 12 });
// In a frame:
if (landed) marks.foot(x, z, heading);
marks.roll(0, wheelX, wheelZ, { radius: 0.09, depth: 0.03 });
marks.update(dt, ground);
```

| Call | What it does |
| --- | --- |
| `foot(x, z, heading, shape)` | Presses one sole. `heading` is the way the toe points, as `Math.atan2(x, z)` gives it. `shape` sets its `length`, `radius` and `depth` in meters |
| `roll(wheel, x, z, shape)` | Rolls wheel 0, 1, 2 or 3 on to a place, with the ribs of its tread. Call it in each frame in which the wheel touches the ground. A jump of more than 3 m in one frame starts a new track |
| `update(dt, ground)` | Sends the marks to the GPU, and writes `square` into the ground's material |
| `clear()` | Smooths the whole square |
| `destroy()` | Removes the pass and its textures |

| Option | Default | What it sets |
| --- | --- | --- |
| `center` | `[0, 0]` | The middle of the square, as x and z |
| `size` | 12 | The side of the square, in meters. Ground outside it takes no marks |
| `texels` | 768 | The texels along each side of the map. A foot needs a texel of about 2 cm |
| `heal` | 0 | How much shallower a mark gets each second, in meters. At 0 the marks stay. The map takes it in shares of a quarter of a millimeter, since smaller ones would round away |
| `start` | None | A function of x and z that gives the depth of the marks that lie there from the start. Below 0, it gives the height of a rim. The add-on asks it once for each texel at the start, so return early where nothing lies |

A frame takes four marks. Feet take the places without a rolling wheel first. While four wheels roll,
one foot at a time borrows a place for four frames, and the wheels lend theirs in turn. That wheel's
next line then covers the way it missed in one straight stretch, for one frame. More than 16 waiting
feet let the oldest go. While the page loads, footprints wait for the first frame, and a wheel's
track begins with that frame.

## The ground's material

The ground is a custom material. It declares the map and the `square` that says where it lies, and
bends its normal with `null3d::cover`:

```wgsl
#import null3d::cover::{cover_marked}

struct Uniforms { square: vec4f }

var marks: texture_2d_array<f32>;

/// How much lower than its level the ground lies at a place, in meters.
fn mark_depth(p: vec2f) -> f32 {
    let share = (p - material.square.xy) / material.square.z + 0.5;
    if (any(share <= vec2f(0.0)) || any(share >= vec2f(1.0))) { return 0.0; }
    let state = textureSampleLevel(marks, marksSampler, share, i32(material.square.w + 0.5), 0.0);
    return state.r - state.g;
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let r = material.square.z / f32(textureDimensions(marks).x);
    let beside = vec4f(
        mark_depth(p + vec2f(r, 0.0)), mark_depth(p - vec2f(r, 0.0)),
        mark_depth(p + vec2f(0.0, r)), mark_depth(p - vec2f(0.0, r)),
    );
    s.normal = cover_marked(input.normal, beside, r);
    s.occlusion = 1.0 - 0.55 * smoothstep(0.0, 0.05, mark_depth(p));
    return s;
}
```

```ts
const ground = ctx.materials.shader({
  wgsl: groundWgsl,
  color: '#dfe7f2',
  uniforms: { square: [...marks.square] },
  textures: { marks: marks.texture },
});
```

[soft-ground.ts](../../lib/soft-ground.ts) is a whole material of this kind, for snow and for sand.
The character demo walks a knight through the snow, and the hero shadow demo drives a car over the
sand.

## Cost

- The pass covers the whole map, so its cost follows `texels` and not the number of marks. It runs
  only in a frame that presses a mark and in the few after it, and while marks heal, once for each
  quarter of a millimeter.
- The map keeps two states of `rgba16float`. At 768 texels they take 18.9 MB on WebGPU and 14.2 MB on
  WebGL2, and at 1,024 texels 33.6 MB and 25.2 MB.
- `start` fills one more map of the same size, 8.4 MB at 1,024 texels. The add-on frees it after the
  first 30 drawn frames. The calls of `start` run in the sketch's thread while the page loads: about
  a million of them at 1,024 texels.
- The ground reads the map five times for each pixel.
- No run on a real GPU has timed it yet.

## Limits

- The marks shade the ground and do not move it, so a low camera beside a deep print sees no wall in
  the ground's outline.
- The square is level and lies still. A walk over a wide field needs a larger square, or a new one
  around the walker.
- The held picture of `?hold=` draws one frame alone, so it shows the marks of `start` and the four
  newest prints. `time.drawn` tells the add-on which frames draw.

It draws the same on WebGPU, on compatibility mode and on WebGL2, where a full-screen pass takes the
compute pass's place. `tests/image/ground-marks.spec.ts` checks the places of the marks on all three,
and `marks.test.ts` checks what the script asks the pass to press.

## Licence

MIT OR Apache-2.0. The engine's two licence files at the repository root hold the terms.
