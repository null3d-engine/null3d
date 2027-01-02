---
id: guides/ui-overlays
title: HTML UI around the scene
summary: "HTML UI on the page; labels that follow objects; GUI panels."
---

# HTML UI around the scene

The page owns the DOM, and the sketch owns the scene. HTML UI, such as menus, scores and settings panels, lives on the page, over or beside the canvas. The page and the sketch talk with messages when something changes.

<details>
<summary>Technical details: HTML UI around the scene at a glance</summary>

```mermaid
flowchart LR
    sketch["Sketch thread:<br/>ui.trackLabel places each label<br/>with the frame's camera"] --> draw["Thread that draws:<br/>keeps the places of the frame<br/>it shows"]
    draw --> page["Page:<br/>moves each bound element<br/>over its object"]
    page -- "postToSketch: clicks, settings" --> sketch
    sketch -- "page.post: values that change" --> page
```

</details>

## Choose how to draw the interface

There are three ways to show text and controls with a scene:

| Way | Where it draws | Use it for |
| --- | --- | --- |
| HTML over the canvas | The browser, over the canvas | Forms, menus with long text, settings, labels that follow objects |
| An [overlay](../api/overlays.md) | The engine, over the finished picture | A game's own menus, scores and icons, with the game's art and motion |
| A texture on a surface ([In-world screens](screens.md)) | The engine, inside the scene | A monitor or a sign that the camera can move around |

Choose HTML when one of these holds:

- A screen reader must read the interface. An overlay is part of the canvas's picture, so it has no text for one.
- The user selects, copies or types text. An overlay has no selection, no caret and no keyboard on a phone.
- The browser must lay the text out, in every language and at the user's own text size.

An overlay draws in the same frame as the scene, so nothing between them lags. Its text and its panels are rows of instance batches, and its look is the sketch's own. The sketch paints the letters, lays them out and finds what a press hits. Put the same meaning in HTML around the canvas, as [Accessibility](accessibility.md) shows.

![A blue car on a stand in a dark paint shop. A see-through panel on the right lists six paints with swatches, names and prices. A small panel at the bottom left has four buttons for the render scale.](../images/api/overlays/drawn-menu.webp)

The [drawn menu demo](https://github.com/null3d-engine/null3d/tree/main/examples/drawn-menu). The engine draws both panels, with their text and buttons, on an overlay.

The [3D labels demo](https://github.com/null3d-engine/null3d/tree/main/examples/css3d-labels) draws HTML cards that turn with the scene. The [screens demo](https://github.com/null3d-engine/null3d/tree/main/examples/canvas-screen) paints screens on walls.

## Messages and labels

Labels that follow scene objects need no messages: the engine moves their elements through memory that its threads share. The sketch side is in [ui.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/ui.ts). The page side is in [labels.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/labels.ts), and its loop in [label-loop.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/label-loop.ts).

## HTML UI on the page

Put the canvas and the UI in one container, and lay the UI over the canvas with CSS. Give overlay layers `pointer-events: none`, and turn pointer events back on for the buttons and panels inside them. The canvas then keeps the pointer everywhere else.

```html
<div id="view" style="position: relative">
  <canvas style="width: 100%; height: 100vh; display: block"></canvas>
  <div id="labels" style="position: absolute; inset: 0; overflow: hidden; pointer-events: none"></div>
  <div id="hud" style="position: absolute; top: 12px; left: 12px; pointer-events: none">
    Score: <span id="score">0</span>
    <button id="pause" style="pointer-events: auto">Pause</button>
  </div>
</div>
```

Send events and changes between the page and the sketch, never per-frame state. A score goes to the page when it changes. A button press goes to the sketch when it happens.

```ts
// page.ts
engine.onSketchMessage((type, data) => {
  if (type === 'score') document.querySelector('#score')!.textContent = String(data);
});
document.querySelector('#pause')!.addEventListener('click', () => engine.postToSketch('pause'));
```

## Labels that follow objects

A label is an element that sits over a scene object. The sketch tracks it with `ui.trackLabel`, and the page binds its element with `engine.labels.bind`. [Labels that follow objects](../api/ui.md) describes both calls. The [picking demo](https://github.com/null3d-engine/null3d/tree/main/examples/picking) tracks a label on each piece as the plinth turns.

The label calls are in [ui.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/sketch/ui.ts) and [labels.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/labels.ts).

This example gives each unit a health bar. The bar follows its unit in every frame, and only the health value travels as a message, when it changes.

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, ui, page, time }) => {
  const camera = scene.createPerspectiveCamera({ position: [0, 6, 12], target: [0, 0, 0] });
  scene.setActiveCamera(camera);
  scene.createDirectionalLight({ direction: [-1, -2, -1] });
  const body = geometry.box();
  const paint = materials.standard({ color: '#4a8cff' });
  const units = [0, 1, 2].map((id) => {
    const unit = scene.createMesh({ mesh: body, material: paint, position: [id * 3 - 3, 0, 0], dynamic: true });
    ui.trackLabel(unit, `hp-${id}`, { offset: [0, 1.2, 0] });
    page.post('hp', { id, value: 100 });
    return unit;
  });
  return {
    onUpdate() {
      units.forEach((unit, id) => unit.setPosition(id * 3 - 3, 0, Math.sin(time.now + id) * 2));
    },
  };
});
```

```ts
// page.ts
const layer = document.querySelector<HTMLElement>('#labels')!;
const bars = new Map<number, HTMLElement>();
engine.onSketchMessage((type, data) => {
  if (type !== 'hp') return;
  const { id, value } = data as { id: number; value: number };
  let bar = bars.get(id);
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'hp';
    layer.append(bar);
    engine.labels.bind(`hp-${id}`, bar);
    bars.set(id, bar);
  }
  bar.style.setProperty('--hp', `${value}%`);
});
```

```css
/* page.css */
.hp { width: 60px; height: 6px; background: linear-gradient(to right, #4caf50 var(--hp), #333 0); }
```

Keep label elements light. The engine writes only their `transform` and `visibility`, which the browser applies without a new layout. Text or size changes inside a label do cost a layout, so change them only when the value changes.

With many labels, bind elements only for the ones the player can see, and untrack the rest. [Labels that follow objects](../api/ui.md#labels-in-the-sketch) gives the limits.

## Labels that are planes of the scene

A label can also be a plane of the scene. It then scales with the distance, and it leans as its object or the camera turns. Give `ui.trackLabel` a `transform`:

- `'world'` turns and scales the element with the object.
- `'billboard'` keeps the element facing the camera. Its `rotation` turns the content in the element's own plane.

```ts
// sketch.ts
ui.trackLabel(panel, 'card-3', { transform: 'world', offset: [0, 1.4, 0] });
ui.trackLabel(crown, 'title', { transform: 'billboard', rotation: 0.1 });
```

The page binds the element as for any label. The parent must cover the canvas, because the engine turns the element with the camera's perspective.

```ts
// page.ts
const card = document.createElement('div');
card.className = 'card';
layer.append(card);
engine.labels.bind('card-3', card);
```

Size the scene around the element's size in CSS pixels, and the browser keeps the text sharp at any distance. [Labels that follow objects](../api/ui.md#labels-as-planes-of-the-scene) gives the units. The [3D labels demo](https://github.com/null3d-engine/null3d/tree/main/examples/css3d-labels) sets a card to `world` and its title to `billboard`.

A plane follows either lens. An orthographic camera turns and scales the element as a perspective camera does. An element can hold any markup, such as an iframe or a form. Give it `pointer-events: auto` if it takes the pointer, because the layer around it passes the pointer through.

[Labels that follow objects](../api/ui.md#labels-in-the-sketch) gives the plane limit and the memory it takes.

### A page under the scene

A plane of the scene can sit over a page. Start the engine on a see-through canvas, put the labels' layer below the canvas, and set no background. The page then shows wherever no object draws.

```ts
// page.ts
const engine = await createEngine({ canvas, sketch, transparent: true });
canvas.before(layer);
```

A page plane shows the page, but the scene behind the plane would draw over it. Give the plane's object a material that writes depth and no color, at the same place and size:

```ts
// sketch.ts
const pagePlane = scene.createMesh({
  mesh: geometry.plane({ width: 800, height: 600 }),
  material: materials.unlit({ colorWrite: false }),
});
ui.trackLabel(pagePlane, 'page', { transform: 'world' });
```

Give the page element the plane's size, 800 by 600 CSS pixels, so that the two rectangles match.

The plane writes its depth and nothing else. Objects behind the page then fail the depth test. Objects in front still draw over it, and a glass object in front still shows the page through itself. An opaque plane would hide the page instead. [Invisible surfaces that hide](../api/materials.md#invisible-surfaces-that-hide) covers the material.

The [depth-only demo](https://github.com/null3d-engine/null3d/tree/main/examples/depth-only) shows the pattern, with glass in front of an embedded page and a hall of glowing pylons behind it.

## GUI panels

A settings panel, such as one made with lil-gui, lives on the page like any other HTML. Each change goes to the sketch as a message, and the sketch applies it in its next frame.

```ts
// page.ts
import GUI from 'lil-gui';

const settings = { exposure: 1, bloom: false };
const gui = new GUI();
gui.add(settings, 'exposure', 0, 3).onChange((value: number) => engine.postToSketch('exposure', value));
gui.add(settings, 'bloom').onChange((on: boolean) => engine.postToSketch('bloom', on));
```

```ts
// sketch.ts
page.onMessage((type, data) => {
  if (type === 'exposure') post.set({ exposure: data as number });
  if (type === 'bloom') post.set({ bloom: data ? {} : false });
});
```

## Related pages

- [Labels that follow objects](../api/ui.md): `ui.trackLabel` and `engine.labels.bind`.
- [The 3D labels demo](https://github.com/null3d-engine/null3d/tree/main/examples/css3d-labels): cards that turn with a ring.
- [Overlays](../api/overlays.md): menus and text that the engine draws.
- [Messages between sketch and page](../api/page.md): `page.post`, `page.onMessage` and `engine.postToSketch`.
- [Messages in both directions](https://github.com/null3d-engine/null3d/tree/main/examples/weighted-transparency): a page button sends a blend to the sketch, and the sketch reports back.
- [Cameras](../api/cameras.md): `worldToScreen` places a single point on the canvas.
- [Accessibility](accessibility.md): meaning in HTML around the canvas.
