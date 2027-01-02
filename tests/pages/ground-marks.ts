// Runs the ground marks add-on in live frames, with the case that the URL names, and gives the picture
// of its map once the sketch has pressed its marks.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

const CASE = new URLSearchParams(location.search).get('case') ?? 'foot';

run('ground-marks', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	// The build rewrites the static address of the sketch module, so the case goes on afterwards.
	const sketch = new URL('./sketches/ground-marks-sketch.ts', import.meta.url);
	sketch.searchParams.set('case', CASE);
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1 });
	await new Promise<void>((resolve) => {
		engine.onSketchMessage((name) => {
			if (name === 'pressed') resolve();
		});
	});
	const { width, height, pixels } = await engine.captureFrame();
	const { tier } = engine.capabilities;
	await engine.destroy();
	let text = '';
	for (const value of pixels) text += String.fromCharCode(value);
	return { tier, width, height, pixels: btoa(text) };
});
