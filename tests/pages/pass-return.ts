// Runs the sketch whose full-screen pass or custom effect goes and comes back, and compares the
// picture after each change with the first one of its kind. Reports the number of pictures with and
// without the pass or the effect, those that differ from the first, and whether the two kinds look
// different, or the first failure that the engine heard. For a sky layer that stays, it also reports
// the pipelines that were built while a material was destroyed.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

run('pass-return', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/pass-return-sketch.ts', import.meta.url);
	sketch.search = location.search;
	// Custom effects need HDR color, which this preset draws on every path.
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1, preset: 'high' });
	const first = new Map<string, string>();
	const seen: Record<string, number> = { with: 0, without: 0 };
	let odd = 0;
	let measured: Promise<{ pipelines: number }> | undefined;
	const error = await new Promise<string | null>((resolve) => {
		// A failure can stop the frames that the sketch waits for, so it ends the test.
		engine.onFailure((failure) => resolve(`${failure.code}: ${failure.message}`));
		engine.onSketchMessage(async (name, data) => {
			if (name === 'done') resolve(data as string | null);
			if (name !== 'look') return;
			const shows = data as string;
			const picture = toBase64((await engine.captureFrame()).pixels);
			seen[shows] = (seen[shows] ?? 0) + 1;
			if (!first.has(shows)) first.set(shows, picture);
			else if (first.get(shows) !== picture) odd++;
			if (shows === 'layer') measured ??= engine.measure(1);
			engine.postToSketch('go');
		});
	});
	const pipelines = (await measured)?.pipelines;
	await engine.destroy();
	return {
		seen,
		odd,
		pipelines,
		differs: first.get('with') !== first.get('without'),
		...(error !== null && { error }),
	};
});
