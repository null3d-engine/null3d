// Draws the scene of sketches/mirror-prepass-sketch.ts, a mirror floor under every kind of thing
// that a mirror draws, and gives the held frame's pixels. The spec compares them with and without a
// depth prepass in the mirror (?mirror-prepass=on).
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

run('mirror-prepass', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/mirror-prepass-sketch.ts', import.meta.url);
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1 });
	const { width, height, pixels } = await engine.captureFrame();
	const tier = engine.capabilities.tier;
	await engine.destroy();
	return { tier, width, height, pixels: toBase64(pixels) };
});
