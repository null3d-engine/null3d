// Draws the mesh churn sketch, whose picture stays the same while it replaces its geometry in every
// frame, or with ?instances the instance churn sketch, which does so with its instance tables.
// Reports the picture before, the count of the frames captured during the churn, those that differ,
// the threading that ran, and the failures that the engine heard. With ?lose, the page takes the GPU
// away in the middle of the churn, and reports what it heard of that.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

/** The frame captured during the churn after which ?lose takes the GPU away. */
const LOSE_AFTER = 4;

run('mesh-churn', async () => {
	const params = new URLSearchParams(location.search);
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: params.has('instances')
			? new URL('./sketches/instance-churn-sketch.ts', import.meta.url)
			: new URL('./sketches/mesh-churn-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		// A named preset skips the preset check, whose choice follows how fast the frames run.
		preset: 'low',
		// The scene's tables start small, so the instance churn makes them grow.
		expectedObjects: 1_000,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	const heard: string[] = [];
	engine.onGpuChange((state) => heard.push(state));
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
		if (during++ === LOSE_AFTER && params.has('lose')) engine.simulateGpuLoss();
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
		heard,
		failures,
	};
});
