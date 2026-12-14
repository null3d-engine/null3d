// Starts the engine on the thermal lobe scene (sketches/thermal-sketch.ts) at one hour, for
// close views of a cumulus tower's surface. `?hour=` sets the hour, `?definition=` the edge's style,
// and the engine's own `?hold=` switch holds the scene's time.
import { createEngine } from '@null3d/engine';

const params = new URLSearchParams(location.search);
const canvas = document.querySelector('canvas');
if (!canvas) throw new Error('the page has no canvas');
const sketch = new URL('./sketches/thermal-sketch.ts', import.meta.url);
for (const name of ['hour', 'altitude', 'look', 'cover', 'variety', 'definition']) {
	const value = params.get(name);
	if (value) sketch.searchParams.set(name, value);
}
const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1 });
await engine.firstFrame;
await engine.presetChecked;
