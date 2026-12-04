// Starts the engine live with the shared textures sketch and reports what it recorded as it loaded
// and destroyed the three levels.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

run('shared-textures', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/shared-textures-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const recorded = await new Promise<unknown>((resolve) =>
		engine.onSketchMessage((name, data) => {
			if (name === 'result') resolve(data);
		}),
	);
	const mode = engine.mode;
	await engine.destroy();
	return { mode, recorded };
});
