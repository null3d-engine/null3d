// Reads the center pixel of several frames of a sketch that replaces the box's material in each
// frame's late update, and the material table's places after them.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** Frames read, each some time after the one before. */
const SAMPLES = 6;
/** Milliseconds between two reads. */
const GAP_MS = 150;

run('material-late', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/material-late-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	await engine.firstFrame;
	const centers: number[][] = [];
	for (let k = 0; k < SAMPLES; k++) {
		await new Promise((resolve) => setTimeout(resolve, GAP_MS));
		const frame = await engine.captureFrame();
		const at = ((frame.height >> 1) * frame.width + (frame.width >> 1)) * 4;
		centers.push([...frame.pixels.slice(at, at + 3)]);
	}
	const places = (await engine.measure(0.2)).materials;
	const { tier } = engine.capabilities;
	await engine.destroy();
	return { tier, centers, places };
});
