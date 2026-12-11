// The encoded physical map's frame beside the same EXR through an identity map. The page loads the
// engine, reads the reference frame, swaps to the encoded map, and reports the two frames'
// difference. The spec serves both maps through routes, so no reference image is kept.
import { createEngine } from '@null3d/engine';
import { changedShare, difference, type Frame } from './lib/frame-difference';
import { run } from './lib/result';

run('lightmap-physical', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	let ready = false;
	let settled = 0;
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/lightmap-physical-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onSketchMessage(name) {
			if (name === 'ready') ready = true;
			if (name === 'settled') settled++;
		},
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	await engine.texturesResident;

	const waitFor = async (test: () => boolean, limitMs: number, what: string) => {
		const until = performance.now() + limitMs;
		while (!test()) {
			if (performance.now() > until) throw new Error(`${what} did not happen in ${limitMs} ms`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	};

	// A still scene settles once a frame differs from the one before only by the pixels that
	// rounding moves. A material swap shows in the next frame that the page reads.
	const steady = async (): Promise<Frame> => {
		let before = await engine.captureFrame();
		const until = performance.now() + 120_000;
		while (performance.now() < until) {
			const next = await engine.captureFrame();
			if (next.width === before.width && next.height === before.height) {
				if (changedShare(next, before) < 0.001) return next;
			}
			before = next;
		}
		return before;
	};

	await waitFor(() => ready, 120_000, 'the sketch’s ready message');
	const reference = await steady();
	engine.postToSketch('encoded');
	await waitFor(() => settled >= 1, 120_000, 'the encoded map’s frame');
	const encoded = await steady();
	await engine.destroy();
	const fromReference = difference(encoded, reference);
	let lit = 0;
	for (let at = 0; at < reference.pixels.length; at += 4) {
		if (
			Math.max(
				reference.pixels[at] as number,
				reference.pixels[at + 1] as number,
				reference.pixels[at + 2] as number,
			) > 8
		)
			lit++;
	}
	return {
		tier: engine.capabilities.tier,
		pixels: reference.width * reference.height,
		mean: fromReference.mean,
		max: fromReference.max,
		share: changedShare(encoded, reference),
		litShare: lit / (reference.width * reference.height),
		failures,
	};
});
