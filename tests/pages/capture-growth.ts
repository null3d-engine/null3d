// Takes pictures back to back while the capture growth sketch adds its boxes. Reports how many
// pictures it took, how many of them differ from each other, how many stages the sketch showed, and
// the failures that the engine heard.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

run('capture-growth', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/capture-growth-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		// A named preset skips the preset check, whose choice follows how fast the frames run.
		preset: 'low',
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	const message = (wanted: string) =>
		new Promise<unknown>((resolve) => {
			const off = engine.onSketchMessage((name, data) => {
				if (name !== wanted) return;
				off();
				resolve(data);
			});
		});
	await message('still');
	const pictures = [toBase64((await engine.captureFrame()).pixels)];
	let stages: unknown;
	const ended = message('over').then((data) => {
		stages = data;
	});
	engine.postToSketch('start', null);
	while (stages === undefined) pictures.push(toBase64((await engine.captureFrame()).pixels));
	await ended;
	pictures.push(toBase64((await engine.captureFrame()).pixels));
	const different = [...new Set(pictures)];
	await engine.destroy();
	return {
		pictures: pictures.length,
		different: different.length,
		sequence: pictures.map((each) => different.indexOf(each)).join(','),
		stages,
		failures,
	};
});
