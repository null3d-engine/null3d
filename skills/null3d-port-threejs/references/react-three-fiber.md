# Porting React Three Fiber and drei

React Three Fiber (R3F) describes a three.js scene as React components that run on the main thread. In null3D the scene lives in `sketch.ts` in a worker, and React keeps doing what it does best: the page UI. The port moves the component tree into imperative sketch code and connects React to the sketch with messages. Engine docs: `porting/react-three-fiber`, `api/page`, `guides/ui-overlays`.

## Contents

1. The target shape
2. A React wrapper for null3D
3. State between React and the sketch
4. R3F and drei mapping
5. Adaptive quality: `PerformanceMonitor` and `AdaptiveDpr`
6. Step by step

## 1. The target shape

```
React app (page)                                 sketch.ts (sketch worker)
----------------                                 -------------------------
<Configurator> UI, forms, menus    --messages--> scene setup and onUpdate
<FourView sketch={sketchUrl} />                  the former <Canvas> contents
labels bound with engine.labels            ui.trackLabel for former <Html> elements
```

The React tree above the former `<Canvas>` barely changes. The subtree inside `<Canvas>` becomes `sketch.ts`.

## 2. A React wrapper for null3D

The wrapper keeps one engine per sketch while the app shows other views. Leaving the view detaches the canvas and pauses the engine; coming back attaches it again, with no new start.

```tsx
import { useEffect, useRef } from 'react';
import { createEngine, type Engine } from '@null3d/engine';

type Props = {
  sketch: URL;
  onMessage?: (type: string, data: unknown) => void;
  onReady?: (engine: Engine) => void;
};

/** How long an engine waits off the page before the wrapper destroys it. */
const KEEP_MS = 60_000;

type Kept = { canvas: HTMLCanvasElement; engine: Promise<Engine>; timer?: number };
const kept = new Map<string, Kept>();

function keptEngine(sketch: URL): Kept {
  let entry = kept.get(sketch.href);
  if (!entry) {
    // The kept engine owns its canvas, which moves between hosts with the engine.
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block';
    entry = { canvas, engine: createEngine({ canvas, sketch }) };
    entry.engine.catch(() => kept.delete(sketch.href));
    kept.set(sketch.href, entry);
  }
  clearTimeout(entry.timer);
  return entry;
}

export function FourView({ sketch, onMessage, onReady }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  useEffect(() => {
    const host = hostRef.current!;
    const entry = keptEngine(sketch);
    let mounted = true;
    let off: (() => void) | undefined;
    host.append(entry.canvas);
    entry.engine.then(
      (engine) => {
        if (!mounted) return;
        engine.attach(host);
        off = engine.onSketchMessage((type, data) => onMessageRef.current?.(type, data));
        onReady?.(engine);
      },
      (error) => console.error(error),
    );
    return () => {
      mounted = false;
      off?.();
      entry.engine.then((engine) => engine.detach(), () => {});
      entry.timer = window.setTimeout(() => {
        kept.delete(sketch.href);
        entry.engine.then((engine) => engine.destroy(), () => {});
      }, KEEP_MS);
    };
  }, [sketch]);

  return <div ref={hostRef} style={{ width: '100%', height: '100%' }} />;
}
```

- Create `sketch` once at module level (`const sketchUrl = new URL('./sketch.ts', import.meta.url)`), so re-renders do not restart the engine.
- React's StrictMode mounts effects twice in development. The second mount finds the kept engine and attaches it, so development starts one engine, as production does.
- A plain component that renders `<canvas ref>`, creates the engine in its effect and calls `destroy()` in the cleanup also works under StrictMode: the second start waits for the first engine to stop, and draws on the same canvas. It starts the engine twice in development. Docs: `api/engine`.
- Each mount adds its own message handler and removes it on unmount, so an old component never hears the sketch.
- A kept engine holds its memory and GPU buffers. For a view the app shows once, destroy the engine on unmount instead of keeping it.

## 3. State between React and the sketch

React to sketch, on change:

```tsx
const [color, setColor] = useState('#c0392b');
const engineRef = useRef<Engine>();
useEffect(() => { engineRef.current?.postToSketch('config', { color }); }, [color]);
// <FourView sketch={sketchUrl} onReady={(e) => { engineRef.current = e; e.postToSketch('config', { color }); }} />
```

Sketch to React, on events:

```ts
// sketch.ts
page.onMessage((type, data) => { if (type === 'config') bodyMaterial.set({ color: data.color }); });
shoe.on('click', () => page.post('part-selected', { name: 'sole' }));   //
```

```tsx
<FourView sketch={sketchUrl} onMessage={(type, data) => { if (type === 'part-selected') setSelected(data.name); }} />
```

Never mirror per-frame scene state into React state: it re-renders React every frame, on the main thread.

## 4. R3F and drei mapping

| R3F or drei | null3D |
| --- | --- |
| `<Canvas camera={{ position, fov }}>` | `scene.createPerspectiveCamera({ position, fov })` in `sketch.ts` |
| `<Canvas dpr={[1, 2]}>` | `createEngine({ maxPixelRatio: 2 })`, or leave it out and the quality preset sets the cap |
| `<Canvas shadows>` | `castShadows` on lights and meshes, `receiveShadows` on receivers; directional, spot and point lights cast them; point lights on High and Ultra |
| `<Canvas gl={{ antialias, alpha }}>` | `createEngine({ antialias: 'msaa' })` or the preset's mode, `createEngine({ transparent: true })` |
| `<Canvas frameloop="demand">` | null3D has no on-demand mode. Pause with `engine.setPaused(true)` while nothing changes |
| `<mesh>` with `<boxGeometry>` and `<meshStandardMaterial>` | `scene.createMesh({ mesh: geometry.box(...), material: materials.standard(...) })` |
| `<group>` | `scene.createGroup()` and `setParent` |
| `<primitive object={gltf.scene} />` | `scene.instantiate(prefab)` |
| `useFrame((state, delta) => ...)` | `onUpdate(dt)` |
| `useThree()` (camera, size, viewport) | The context: `scene`, `ctx.engine.viewport` |
| `useLoader(GLTFLoader, url)`, drei `useGLTF(url)` | `await assets.loadGltf(url)` |
| `useGLTF.preload(url)`, `<Preload all />` | `assets.preload([...])` and `scene.warmUp()` |
| `<Suspense fallback>`, drei `<Loader>`, `useProgress` | `assets.onProgress` plus a `'loading'` message; the page shows the loader |
| drei `useAnimations(animations, ref)` | `obj.animator()` |
| drei `<OrbitControls makeDefault />` | `createOrbitControls(ctx, camera, options)` |
| drei `<Environment preset="studio" />` | Download the preset's HDR file, make it a map with `bunx @null3d/cli assets env studio.hdr studio.ktx2`, then `scene.setEnvironment(await assets.loadEnvironment('/studio.ktx2'))`. For neutral light with no file of your own: `scene.setEnvironment(await assets.builtinEnvironment('room'))`, three.js's `RoomEnvironment` |
| drei `<Environment files="x.hdr" background />` | `assets.loadEnvironment('/x.hdr')`, or the map of `bunx @null3d/cli assets env x.hdr x.ktx2`, then `setEnvironment` and `setBackground` |
| drei `<ContactShadows />` | `materials.shadowCatcher` on a ground plane, which shows the directional light's own shadow. null3D has no blurred, distance-faded contact shadows |
| drei `<Html>` | `ui.trackLabel` in the sketch, `engine.labels.bind` on the page, with the HTML rendered by React |
| drei `<Text>`, `<Text3D>` | null3D draws no text of its own. Use HTML labels, a text texture, or a text mesh baked into glTF |
| drei `<Instances>`, `<Instance>`, `<Merged>` | `scene.createInstances` |
| drei `<Sky>` | `scene.setBackground({ sky: { sunPosition, turbidity, rayleigh, ... } })`, with the same props; drop `distance`. For its light, as drei `<Environment>` with a `<Sky>` child: `scene.setEnvironment(await assets.skyEnvironment())` |
| drei `<Stars>` | `scene.createPoints` |
| drei `<Float>` | A sine offset in `onUpdate` |
| drei `<Center>`, `<Bounds>` | `prefab.bounds` and a camera fit computed at setup |
| drei `<PerformanceMonitor>`, `<AdaptiveDpr>`, `<AdaptiveEvents>`; `<Canvas performance>` | Remove them: the engine's frame-budget governor does this work (section 5) |
| drei `<Stats>` | `debug.stats(true)` in the sketch, or `createEngine({ stats: true })` on the page; `engine.measure(seconds)` on the page for percentiles |
| Mesh events: `onClick`, `onPointerDown`, `onPointerUp`, `onPointerMove`, `onPointerOver` or `onPointerEnter`, `onPointerOut` or `onPointerLeave` | `obj.on('click' | 'pointerdown' | 'pointerup' | 'pointermove' | 'pointerenter' | 'pointerleave', fn)`, then `page.post` if React needs to know. Only the closest object and its parents get an event, where r3f also passes it to the objects behind |
| `@react-three/postprocessing` `<EffectComposer>` with `<Bloom>` and others | `post.set`: tone mapping, and `autoExposure`, bloom, `ao`, `dof`, `outline`, `lut` and `vignette`; `references/post-processing.md` maps the other effects. `<Outline selection={...}>` becomes `setOutlined(true)` on each selected mesh, and its props map as `OutlineEffect`'s do |
| `@react-three/rapier` | Rapier inside the sketch worker (null3d-develop recipe 11) |
| Components that change props every frame through React state | `onUpdate` logic; React sends intent, not frames |

## 5. Adaptive quality: `PerformanceMonitor` and `AdaptiveDpr`

drei's components measure the frame rate on the main thread, and the app reacts by changing the pixel ratio. null3D has this built in. Its frame-budget governor runs in the engine, with no component (`concepts/quality-presets`). Low and Medium, the presets of phones and tablets, turn it on. High and Ultra leave it off, so a desktop keeps its picture. If the R3F app adapts on desktops too, call `quality.set({ governor: true })` in the setup. Remove the drei components, and do not rebuild them with your own frame timer, because it would fight the governor.

| drei | What it does | null3D |
| --- | --- | --- |
| `<PerformanceMonitor onDecline onIncline>` that sets `dpr` | Measures frames per second, and calls back when the rate leaves its bounds | The governor lowers the render scale when frames run over budget for about a second, and raises it after about 5 seconds with time to spare. It aims for the display's rate, up to 60 frames per second |
| `onChange={({ factor }) => setDpr(...)}` | Maps a factor from 0 to 1 onto a pixel ratio range | `quality.set({ minRenderScale, maxRenderScale })` in the sketch sets the range that the render scale moves in. `quality.renderScale` reads the current scale |
| `<Canvas dpr={[1, 2]}>` | Caps the pixel ratio | `createEngine({ maxPixelRatio: 2 })`, or the preset's cap. The render scale works below this cap, so the canvas never changes size |
| `onDecline` handlers that cut particles or effects | App-specific lightening | `quality.setBudget({ name, ms, min, onScale })`: the governor lowers the budget's scale in steps of 0.25, one before each step of the render scale, and `onScale` sets the count from the scale. Keep counts per preset in one table keyed by `quality.preset`, and recount in `quality.onChange` |
| `onFallback` after `flipflops` | Gives up after the rate swings too often | Not needed: a step up that fails doubles the governor's wait before it tries that setting again, so quality settles instead of swinging. A player's choice of a lighter preset goes through `quality.setPreset` |
| `<AdaptiveDpr pixelated />` with `performance.regress()` | Drops the pixel ratio while the camera moves, then restores it | No equivalent. The governor follows frame times, not camera movement. Remove `regress()` calls from controls |
| `<AdaptiveEvents />` | Turns off pointer raycasts while regressed | Not needed: null3D casts no pointer rays on the main thread |

The governor judges each window by the slower of two rates: frames presented, and frames that the GPU finished. A main-thread frame counter sees only the first, so it misses a GPU that falls behind while the page still presents frames. After the render scale reaches `minRenderScale`, it lowers your budgets, then its own settings in turn. Those are the level-of-detail threshold, far shadow cascades, the shadow filter, bloom, ambient occlusion and the rest (`concepts/quality-presets`).

```ts
// sketch.ts: the R3F app used <PerformanceMonitor onChange={({ factor }) => setDpr(0.5 + 1.5 * factor)} />.
// The cap (2) moves to createEngine({ maxPixelRatio: 2 }) on the page. The low end becomes a render scale.
// The app adapted on every device, so the governor runs on High and Ultra too.
quality.set({ governor: true, minRenderScale: 0.5, maxRenderScale: 1 });
const SPARKS = { low: 500, medium: 1000, high: 2000, ultra: 4000 };
let sparkScale = 1;
const sparkCount = () => Math.round(SPARKS[quality.preset] * sparkScale);
quality.setBudget({
  name: 'sparks',
  ms: 1,                                       // the sparks' time per frame at full quality
  min: 0.5,                                    // never fewer than half
  onScale: (scale) => {                        // called at once, then whenever the governor moves the scale
    sparkScale = scale;
    sparks.setActiveCount(sparkCount());
  },
});
quality.onChange(() => sparks.setActiveCount(sparkCount()));  // a new preset or a governor step
```

To measure the scene's own cost while you port it, turn the governor off with `quality.set({ governor: false })`. Take that line out before you ship, so phones keep the governor.

## 6. Step by step

1. Draw the scene tree: list every component inside `<Canvas>` with its props, and mark which props come from React state.
2. Write `sketch.ts` that creates the same objects at setup. Props that React changes become `page.onMessage` handlers.
3. Move `useFrame` bodies into `onUpdate`, turning refs into handles or batch rows.
4. Replace `<Canvas>` with `<FourView>`.
5. Route events: mesh events become `obj.on(...)` in the sketch plus `page.post` to React.
6. Replace `<Html>` elements with tracked labels, rendered by React on the page.
7. Compare parity images per camera view, then measure performance (`references/verification.md`).
