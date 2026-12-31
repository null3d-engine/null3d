# Wind for null3D

`@null3d/wind` makes the air in a null3D scene. One field moves every plant, flag and smoke card
that reads it, so a gust that crosses a field reaches all of them together. The air is solved: a
grid that follows the camera carries it from frame to frame. A gust therefore bends through the
scene, and a body leaves a wake that outlives it. A steady wind slows near the ground, and swirls
turn without piling up.

## Use

```ts
import { defineSketch } from '@null3d/engine';
import { createWind } from '@null3d/wind';

export default defineSketch((ctx) => {
  const { scene } = ctx;
  const camera = scene.createPerspectiveCamera({ position: [0, 6, 18], target: [0, 1, 0] });
  scene.setActiveCamera(camera);

  const wind = createWind(ctx, { camera, box: 128 });
  wind.setBase(4, 0.4);

  const leaf = ctx.materials.shader({
    wgsl: leafShader,
    textures: { wind: wind.field.texture },
    uniforms: {
      origin: wind.field.origin,
      size: wind.field.size,
      layer: wind.field.texture.layer,
      base: wind.field.air.base,
      gust: wind.field.air.gust,
      swirl: wind.field.air.swirl,
    },
  });
  let windTexture = wind.field.texture;

  let nextGust = 0;
  return {
    onUpdate() {
      // A gust every four seconds, sent where the air enters the scene.
      if (ctx.time.now > nextGust) {
        wind.gust([-40, 6], 6);
        nextGust = ctx.time.now + 4;
      }
      wind.update();
      // A preset change can make the grid again, with a new texture, or keep no grid.
      if (wind.field.texture !== windTexture) {
        windTexture = wind.field.texture;
        leaf.setMaps({ wind: windTexture });
        leaf.setUniform('size', wind.field.size);
      }
      leaf.setUniform('layer', windTexture.layer);
      leaf.setUniform('origin', wind.field.origin);
    },
  };
});
```

Call `update` once in each frame. The add-on makes no object of its own; a sketch that pushes every frame keeps one two-number array for the place. Until the browser has optimized the add-on's functions, a fraction that crosses one of its calls becomes an object, as in the engine's own steps.

## The field

The field is one `rgba16float` texture over a box of ground that follows the camera. One pass keeps
two states of it: the air of the frame before, and the air it steps toward. The preset sets the
time between steps, the pressure iterations of a cycle and the grid's size. Where it runs, by
default on phones and tablets, the frame-budget governor lightens them when frames take too long. A
wake therefore lasts after the body that made it has gone.

A reader samples it with one texture read at each vertex. The shader build resolves the engine's
library and the project's own modules, and no module of an add-on. So a reader's WGSL holds copies
of two blocks: the steady field and the sampling function.

The two blocks are in `shaders/field.wgsl` and on the `api/wind` docs page. A test keeps every copy
equal to the one in the package. A project whose materials share the copies puts them in a module
of its own, which the Vite plugin's `shaders.modules` option lists.

`read(points, out)` gives the air at many places, three numbers a place, worked out by the add-on's
WebAssembly in a job worker. Use it in a frame, which is what moves a sketch's own objects with the
air. The answer lands before the next frame's update. A call that arrives while another waits for
its answer replaces that ask: the newest ask wins, and the replaced one's array keeps its numbers.
`sample(x, y, z, out)` gives the analytic air
on the CPU, which suits a test and a read outside a frame. The solved air is on the GPU.

## Costs and limits

- The pass fills one texture of `grid` by `grid` texels in each frame, and a reader spends one
  texture slot on it. A page that gives `grid` keeps it; otherwise the preset's row sets it.
- The pass holds two states, so it costs twice the texture's memory, and one cycle takes the
  preset's pressure steps and two more runs. A live frame runs a few cycles at most. On a device
  whose frames take longer than a fifteenth of a second, the grid's air then runs slower than the
  sketch's time. The frames there do not grow with the field's work.
- A page that gives `grid` at Low gets the cheapest field of any preset. Low's rows run a cycle 15
  times a second, with 8 pressure steps.
- A device without float render targets keeps no grid. There `field.size` is zero, so a reader
  works the air out from the steady field and a plant still moves.
- A place outside the box reads the steady field at its own place, at the height that the texture
  holds. So the air carries on past the box, instead of holding the box's edge. A page's pushes and
  a gust that the page sends turn the air inside the box only.

`@null3d/wind` owns the wind. A scene makes its air with it, not with a hand-written field of its
own, so there is one wind for every reader.
