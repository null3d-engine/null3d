// Starts the engine with the capsule shadow loop's sketch on the page's own thread (?threads=off),
// so the sketch's loop is a function on the page's global object. The test runs it by name while
// the engine is paused, so no frame of the sketch's own runs beside it.
// `__null3dSetPaused(paused)` pauses the engine, which the test does before it samples.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

run('capsule-frame-loop', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/capsule-frame-loop-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	(globalThis as { __null3dSetPaused?: (paused: boolean) => void }).__null3dSetPaused = (paused) =>
		engine.setPaused(paused);
	await engine.firstFrame;
	return {
		loops: Object.keys(globalThis)
			.filter((name) => /^__null3d\w+FrameLoop$/.test(name))
			.sort(),
	};
});
