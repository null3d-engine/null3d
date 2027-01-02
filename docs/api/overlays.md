---
id: api/overlays
title: Overlays
summary: "createOverlay; menus and text drawn over the finished picture, sharp at every render scale."
---

# Overlays

An overlay draws chosen objects over the finished picture, at the canvas's own pixels. Use it for a menu, a score or a map that the engine draws. The objects show their own sRGB colors. The render scale, the tone curve and the effects of the scene do not touch them.

![A blue car on a stand in a dark paint shop. A see-through panel on the right lists six paints with swatches, names and prices. A small panel at the bottom left has four buttons for the render scale.](../images/api/overlays/drawn-menu.webp)

The [drawn menu demo](https://github.com/null3d-engine/null3d/tree/main/examples/drawn-menu). The engine draws both panels, with their text and buttons, on an overlay.

![The same two lines of text twice. Above, the letters are gray with rough, blurred edges. Below, they are white and sharp.](../images/api/overlays/text-in-scene-and-overlay.webp)

Text of 12 and 16 pixels at half the render scale, enlarged four times: on a see-through plane of the scene above, and on an overlay below.

The calls are in [overlay.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/overlay.ts), and the pass is in [overlay.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/overlay.rs).

```ts
import { defineSketch } from '@null3d/engine';

const MENU = 1 << 8;

export default defineSketch(({ scene, geometry, materials, textures }) => {
  scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 2, 8] }));
  scene.createOverlay({ layers: MENU });

  // Paint the text with any font that the sketch has loaded.
  const canvas = new OffscreenCanvas(256, 64);
  const paint = canvas.getContext('2d')!;
  paint.font = '24px sans-serif';
  paint.fillStyle = '#ffffff';
  paint.fillText('New game', 16, 40);

  const label = scene.createMesh({
    mesh: geometry.plane({ width: 256, height: 64 }),
    material: materials.unlit({
      map: textures.fromCanvas(canvas, { mipmaps: false }),
      alphaMode: 'blend',
    }),
    position: [20 + 128, -(20 + 32), 0], // 20 CSS pixels from the top-left corner
    layers: MENU,
  });
  label.setRenderOrder(1);
  return {};
});
```

## Choose the objects

`scene.createOverlay({ layers })` takes a 32-bit mask of [render layers](../concepts/render-layers.md). An object on one of those layers leaves the scene. No camera, shadow, reflection or render pass shows it. The mask cannot include layer 0, where every object starts.

Raycasts, picks and overlap tests leave the overlay's objects out. To find what the pointer is over, compare its place in CSS pixels with the boxes of your menu.

The overlay covers the whole canvas once, over every view of `scene.createView`.

An overlay draws meshes, instance batches, sprites and points with unlit materials. It also draws custom materials whose WGSL declares `fn unlit`. It draws nothing of lit materials, lines, particles and posed meshes, and development builds report each such object as [E1227](../errors/E1227.md).

A scene takes up to four overlays. A later one covers an earlier one.

## Units and camera

By default one unit is one CSS pixel. The origin is the canvas's top-left corner, x points right and y points up. So the canvas lies at negative y. The camera follows a resize and a new device pixel ratio with no code of the sketch.

Give `camera` to draw from a camera of the scene instead. `overlay.setCamera(null)` returns to CSS pixels.

## Order and blending

- Objects draw in the order of `setRenderOrder`, lower first. Meshes and instance, sprite, point and line batches have the call.
- Objects of one order draw meshes first, then batches. The rows of one batch draw in their row order.
- There is no depth test. An overlay always covers the scene.
- Objects do not hide one another by depth either, so give a panel a lower order than its text.
- Colors blend on the display's sRGB values, as a browser blends HTML over a canvas.

## Set the look

The sketch decides the whole look. The engine gives no buttons, themes or text layout.

- **Text and icons:** paint them on an `OffscreenCanvas`, and draw the canvas as a texture. After a new painting, call `texture.refresh`.
- **Many items:** put them in one instance batch. With `colors` and `values`, each row has its own color and four numbers for the shader. The colors are linear.
- **Shapes:** a custom material draws rounded corners, borders, gradients or a cut-off scroll area.

This material draws panels with rounded corners. Each row's values give its width, its height and its corner radius in CSS pixels.

```ts
const panelWgsl = /* wgsl */ `
fn unlit(input: SurfaceInput) -> vec4f {
    let extent = object.values.xy * 0.5;
    let radius = object.values.z;
    let corner = abs((input.uv - 0.5) * object.values.xy) - extent + radius;
    let edge = length(max(corner, vec2f(0.0))) + min(max(corner.x, corner.y), 0.0) - radius;
    let pixel = fwidth(input.uv.y) * object.values.y; // a canvas pixel in the overlay's units
    return vec4f(input.vertexColor.rgb, input.vertexColor.a * saturate(0.5 - edge / pixel));
}
`;
```

Leave `dynamic` out of a menu's batches. A still menu then uploads nothing on either GPU path.

To change the look while the sketch runs, write new rows and call `markDirty`, set a material's values, or paint the canvas again.

## Show, hide and remove

`overlay.setEnabled(false)` hides the overlay, and its objects stay out of the scene. `overlay.destroy()` removes it. Its objects then draw again for the cameras that see their layers.

## When HTML is the better choice

HTML gives screen readers, text selection and typing. A drawn overlay gives none of them. [HTML UI around the scene](../guides/ui-overlays.md) shows how to put HTML over the canvas.

## Related pages

- [Render layers](../concepts/render-layers.md): the masks that choose an overlay's objects.
- [Instances and batching](../concepts/instances.md): rows with colors and values.
- [Textures](textures.md): textures from a canvas.

## API reference

[The API reference](reference/overlays.md) lists every export of this page with its type and description. The engine's doc comments make it.
