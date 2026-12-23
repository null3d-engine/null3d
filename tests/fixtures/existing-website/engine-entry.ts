// The entry of an engine folder, as the guide to existing websites gives it: the engine and the
// sketch for a page that starts them itself, and one call that a page's first script and its
// component share.
import { createEngine, type Engine } from '@null3d/engine';

export { createEngine };
export const SKETCH = new URL('./sketch.ts', import.meta.url);

const started = new WeakMap<HTMLCanvasElement, Promise<Engine>>();

/** The engine of a canvas, which the first call starts. */
export function startScene(canvas: HTMLCanvasElement): Promise<Engine> {
	let engine = started.get(canvas);
	if (!engine) {
		engine = createEngine({ canvas, sketch: SKETCH, preset: 'low' });
		started.set(canvas, engine);
	}
	return engine;
}
