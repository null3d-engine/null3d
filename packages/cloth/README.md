# Cloth for null3D

`@null3d/cloth` moves cloth in the wind: flags, awnings, laundry, curtains, sails, bunting and ropes
with lanterns on them. A solver on the engine's job workers moves the pieces near the camera, with
folds, pins, gravity and simple shapes that the cloth stays out of. The vertex shader bends the rest.

## Use

```ts
import { defineSketch } from '@null3d/engine';
import { createCloth } from '@null3d/cloth';

export default defineSketch((ctx) => {
  const camera = ctx.scene.createPerspectiveCamera({ position: [0, 3, 9], target: [0, 3, 0] });
  ctx.scene.setActiveCamera(camera);

  const cloth = createCloth(ctx, { camera, air: { speed: 5 } });
  cloth.flag({ at: [-3, 5, 0], size: [1.8, 1.2], colors: ['#1d4e89', '#f4f1e8', '#c8102e'] });
  cloth.awning({ at: [2, 3, 0], width: 3, depth: 1.4, colors: ['#f4efe2', '#a63a32'] });

  return {
    onUpdate() {
      cloth.update();
    },
  };
});
```

Call `update` once in each frame. A page that has the wind add-on's field passes it as `wind`, and the
same gust then moves the cloth, the grass and the trees.

Each maker returns a handle. `move` takes new anchors, as when a boat carries its flag, and `destroy`
removes the piece. An option that a maker does not know, or a value that it cannot use, stops the call
with an error that names the option.

The full guide is on the [cloth docs page](https://null3d.dev/docs/api/cloth/).
