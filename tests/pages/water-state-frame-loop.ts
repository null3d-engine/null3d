// Starts the engine with the water state grid's frame-loop sketch on the page's own thread
// (?threads=off), so the sketch's loop is a function on the page's global object. The test runs the
// loop by name while the engine is paused, so no frame of the sketch's own runs beside it.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

run('water-state-frame-loop', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/water-state-frame-loop-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	(globalThis as { __null3dSetPaused?: (paused: boolean) => void }).__null3dSetPaused = (paused) =>
		engine.setPaused(paused);
	await engine.firstFrame;
	const loop = (globalThis as { __null3dWaterStateFrameLoop?: unknown })
		.__null3dWaterStateFrameLoop;
	return { loop: typeof loop };
});
