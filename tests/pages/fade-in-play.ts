// Runs a fixed preset whose distance bands fade at each edge, waits for the scene to settle, and
// then brings a sphere into the fade at its band's start: `?cross=move` moves a sphere that stood
// before the band, and `?cross=add` adds a sphere of the same mesh and material there. The page
// measures the frames meanwhile, and reports the draws that they skipped, the pipelines that they
// built, and a frame with the sphere in the fade. The fade's pipelines stand in the scene's layout
// whenever fades are on, so the scene's first frames build them, and the crossing builds nothing.
import { createEngine } from '@null3d/engine';
import {
	CROSS_MESSAGE,
	CROSSED_MESSAGE,
	type FadeCross,
	type FadeInPlayResult,
} from '../lib/fade-in-play-checks';
import { run } from './lib/result';

/** The seconds that the measurement spans: the crossing and the frames after it. */
const MEASURE_SECONDS = 2;
/** The wait after the crossing before the page captures a frame, in ms. */
const CAPTURE_AFTER_MS = 500;

run('fade-in-play', async (): Promise<FadeInPlayResult> => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const cross: FadeCross =
		new URLSearchParams(location.search).get('cross') === 'add' ? 'add' : 'move';
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/fade-in-play-sketch.ts', import.meta.url),
	});
	try {
		await engine.settled;
		// The sketch tells whether its distance bands fade once the sphere stands in the fade.
		const crossed = new Promise<boolean>((resolve) =>
			engine.onSketchMessage((name, data) => {
				if (name === CROSSED_MESSAGE) resolve(data as boolean);
			}),
		);
		const measured = engine.measure(MEASURE_SECONDS);
		engine.postToSketch(CROSS_MESSAGE, cross);
		const fades = await crossed;
		await new Promise((resolve) => setTimeout(resolve, CAPTURE_AFTER_MS));
		const frame = await engine.captureFrame();
		const stats = await measured;
		let spherePixels = 0;
		for (let at = 0; at < frame.pixels.length; at += 4) {
			const { pixels } = frame;
			if ((pixels[at] ?? 0) > 128 && (pixels[at + 1] ?? 0) < 96 && (pixels[at + 2] ?? 0) < 96)
				spherePixels++;
		}
		const image = new ImageData(new Uint8ClampedArray(frame.pixels), frame.width, frame.height);
		const copy = document.createElement('canvas');
		copy.width = frame.width;
		copy.height = frame.height;
		copy.getContext('2d')?.putImageData(image, 0, 0);
		return {
			tier: engine.capabilities.tier,
			preset: engine.quality.preset,
			fades,
			skippedDraws: stats.skippedDraws,
			pipelines: stats.pipelines,
			spherePixels,
			picture: copy.toDataURL('image/png'),
		};
	} finally {
		await engine.destroy();
	}
});
