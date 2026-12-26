// Runs a sketch live, and reads a frame back once its scene has settled, with the draws that arrive
// after the first frame. `?sketch=` names the sketch among this folder's, with switches of its own.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

run('late-draws', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const errors: string[] = [];
	const engine = await createEngine({
		canvas,
		sketch: new URL(
			`/tests/pages/sketches/${new URLSearchParams(location.search).get('sketch')}`,
			location.href,
		),
		maxPixelRatio: 1,
	});
	engine.onFailure((failure) => errors.push(failure.message));
	await engine.settled;
	const { width, height, pixels } = await engine.captureFrame();
	const { directDraws } = engine.capabilities;
	await engine.destroy();
	return { directDraws, width, height, pixels: toBase64(pixels), errors };
});
