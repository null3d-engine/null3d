// Runs the cloth add-on through the life of its pieces, live: a flag on a pole that moves in every
// frame, many pieces and cloth systems made and removed, and a crowd of flags too far away for the
// solver.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** Seconds that each measurement runs: a few frames, so the newest frame has seen the step. */
const MEASURE_SECONDS = 0.25;

run('cloth-life', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const size = new URLSearchParams(location.search).get('size')?.split('x').map(Number);
	if (size) {
		canvas.style.width = `${size[0]}px`;
		canvas.style.height = `${size[1]}px`;
	}
	const replies = new Map<string, (data: unknown) => void>();
	const sketch = new URL('./sketches/cloth-life-sketch.ts', import.meta.url);
	sketch.search = location.search;
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		onSketchMessage: (name, data) => replies.get(name)?.(data),
	});
	const ask = <T>(name: string) =>
		new Promise<T>((resolve) => {
			replies.set(name, resolve as (data: unknown) => void);
			engine.postToSketch(name);
		});
	await engine.firstFrame;
	const steady = await ask('steady');
	const ride = await ask('ride');
	const touch = await ask('touch');
	const before = (await engine.measure(MEASURE_SECONDS)).materials.used;
	const churn = await ask('churn');
	const after = (await engine.measure(MEASURE_SECONDS)).materials.used;
	await ask('crowd');
	const triangles = (await engine.measure(MEASURE_SECONDS)).triangles.median;
	const { tier } = engine.capabilities;
	await engine.destroy();
	return {
		tier,
		shared: typeof SharedArrayBuffer !== 'undefined',
		steady,
		ride,
		touch,
		before,
		churn,
		after,
		triangles,
	};
});
