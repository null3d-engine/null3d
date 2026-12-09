// A white quad under one point light, drawn with the live light and with a light map that holds the
// same radiance at the material's documented intensity. The page reads both frames back through the
// engine and gives their difference, and the difference of the same map at an intensity of 1, which
// is pi times darker. The sketch builds the map from the light's own values, so the test keeps no
// reference image.
import { createEngine } from '@null3d/engine';
import { changedShare, difference, type Frame } from './lib/frame-difference';
import { run } from './lib/result';

/** What the page publishes. */
interface LightMapContractResult {
	tier: string;
	pixels: number;
	/** The mean and largest channel difference between the light map's frame and the live light's. */
	mean: number;
	max: number;
	/** The share of pixels that the light map moves from the live light's frame. */
	share: number;
	/** The share of the live frame's pixels that the light lights above the black. */
	litShare: number;
	/** The same figures for the map at an intensity of 1, which must be darker. */
	lowMean: number;
	lowShare: number;
	failures: string[];
	error?: string;
}

run('lightmap-contract', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	let settled = 0;
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/lightmap-contract-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onSketchMessage(name) {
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
	// rounding moves. A material or light change shows in the next frame that the page reads.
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

	const live = await steady();
	engine.postToSketch('map');
	await waitFor(() => settled >= 1, 60_000, 'the light map’s frame');
	const mapped = await steady();
	engine.postToSketch('low');
	await waitFor(() => settled >= 2, 60_000, 'the map at intensity 1’s frame');
	const low = await steady();
	await engine.destroy();
	const fromLive = difference(mapped, live);
	const fromLiveLow = difference(low, live);
	let lit = 0;
	for (let at = 0; at < live.pixels.length; at += 4) {
		if (
			Math.max(
				live.pixels[at] as number,
				live.pixels[at + 1] as number,
				live.pixels[at + 2] as number,
			) > 8
		)
			lit++;
	}
	return {
		tier: engine.capabilities.tier,
		pixels: live.width * live.height,
		mean: fromLive.mean,
		max: fromLive.max,
		share: changedShare(mapped, live),
		litShare: lit / (live.width * live.height),
		lowMean: fromLiveLow.mean,
		lowShare: changedShare(low, live),
		failures,
	};
});
