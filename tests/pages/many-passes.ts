// Draws as many scene passes as a scene can add, each into a texture of its own size, and reports
// the color in the middle of the plane that shows each one.
import { createEngine } from '@null3d/engine';
import { PASSES, planeCenter } from '../lib/many-passes.ts';
import { run } from './lib/result';

run('many-passes', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/many-passes-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const tier = engine.capabilities.tier;
	const drawn = new Promise<void>((resolve) => engine.onSketchMessage(() => resolve()));
	const failed = new Promise<never>((_, reject) => engine.onFailure(reject));
	await Promise.race([drawn, failed]);
	const { pixels, width, height } = await Promise.race([engine.captureFrame(), failed]);
	const colors = Array.from({ length: PASSES }, (_, k) => {
		const [x, y] = planeCenter(k);
		const at = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
		return Array.from(pixels.subarray(at, at + 3));
	});
	await engine.destroy();
	return { tier, colors };
});
