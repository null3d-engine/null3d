// A live page of a reflection on water whose ripples advance a fixed step each drawn frame, so a
// slow GPU changes its water no more per frame than a fast one, and whose camera jumps each half
// second. ?every draws the reflection once in that many frames. See reflection-lag.spec.ts.
import { createEngine } from '@null3d/engine';

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const params = new URLSearchParams(location.search);
const every = params.get('every') ?? '1';
// ?jump=<frames> sets the camera's own period; without a number the sketch keeps its own. The sketch
// reads the first `jump` of its address, so the address names it once.
const jump = params.get('jump') ?? '';
const sketch = new URL('./sketches/reflection-sketch.ts', import.meta.url);
sketch.search = `?water&ripples=frames&jump=${jump}&every=${every}`;
(globalThis as { __ready?: boolean }).__ready = false;
const engine = await createEngine({ canvas, sketch, preset: 'high' });
// A page hides its loader at these promises. A capture that starts before them would record the
// frames that upload without drawing, whose cleared canvas is no frame of the scene.
await engine.firstFrame;
await engine.texturesResident;
(globalThis as { __ready?: boolean }).__ready = true;
