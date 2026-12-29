// Draws the debug view that ?view= names over a scene with soft shadows, cloud shadows, bounce
// light and local lights that cast shadows. The page settles, captures a frame, and publishes the
// errors, so the browser test builds every debug view against those features and reads that it drew.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

run('debug-views', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const errors: string[] = [];
	const sketch = new URL('./sketches/debug-views-sketch.ts', import.meta.url);
	sketch.search = location.search;
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		pointLightShadows: true,
	});
	engine.onFailure((failure) => errors.push(failure.message));
	engine.onSketchError((error) => errors.push(error.message));
	let settled: string | undefined;
	try {
		await engine.settled;
	} catch (error) {
		settled = error instanceof Error ? error.message : String(error);
	}
	let frame: number | undefined;
	let capture: string | undefined;
	if (settled === undefined) {
		try {
			frame = (await engine.captureFrame()).frame;
		} catch (error) {
			capture = error instanceof Error ? error.message : String(error);
		}
	}
	const { directDraws, tier } = engine.capabilities;
	await engine.destroy();
	return { tier, directDraws, errors, settled, capture, frame };
});
