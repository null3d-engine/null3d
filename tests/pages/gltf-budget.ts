// Starts the engine live with the glTF budget sketch and reports what it recorded once every
// texture is on the GPU.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

run('gltf-budget', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/gltf-budget-sketch.ts', import.meta.url),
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
