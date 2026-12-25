// Draws the mesh churn sketch, whose picture stays the same while it replaces its geometry in every
// frame. Reports the picture before, the count of the frames captured during the churn, those that
// differ, the threading that ran, and the failures that the engine heard.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

run('mesh-churn', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/mesh-churn-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		// A named preset skips the preset check, whose choice follows how fast the frames run.
		preset: 'low',
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	const message = (wanted: string) =>
		new Promise<void>((resolve) => {
			const off = engine.onSketchMessage((name) => {
				if (name !== wanted) return;
				off();
				resolve();
			});
		});
	await message('still');
	const { width, height, pixels } = await engine.captureFrame();
	const still = toBase64(pixels);
	const middle = ((height >> 1) * width + (width >> 1)) * 4;
	let over = false;
	const ended = message('over').then(() => {
		over = true;
	});
	engine.postToSketch('churn', null);
	let during = 0;
	let odd = 0;
	while (!over) {
		during++;
		if (toBase64((await engine.captureFrame()).pixels) !== still) odd++;
	}
	await ended;
	const { mode } = engine;
	await engine.destroy();
	return {
		middle: [...pixels.subarray(middle, middle + 3)],
		corner: [...pixels.subarray(0, 3)],
		during,
		odd,
		latency: mode.latency,
		failures,
	};
});
