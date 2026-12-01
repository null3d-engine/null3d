// Starts the engine with the water add-on's frame-loop sketch on the page's own thread
// (?threads=off), so the sketch's loop is a function on the page's global object. The test runs the
// loop by name while the engine is paused, so no frame of the sketch's own runs beside it.
// `__null3dSetPaused(paused)` pauses the engine, which the test does before it samples.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

run('water-frame-loop', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/water-frame-loop-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	(globalThis as { __null3dSetPaused?: (paused: boolean) => void }).__null3dSetPaused = (paused) =>
		engine.setPaused(paused);
	// The water compiles its material and adds the effect before the loop runs, so the loop measures
	// a frame's work and not a first use.
	await engine.firstFrame;
	const loop = (globalThis as { __null3dWaterFrameLoop?: unknown }).__null3dWaterFrameLoop;
	return { loop: typeof loop };
});
