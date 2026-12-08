// A model whose second texture coordinates collapse every triangle onto one point samples one
// texel of the light map, wherever the surface lies. The page reads two frames: one with the
// light map's default padding, whose ring reaches the sampled point and draws the island's color,
// and one with padding 0, which leaves the point black. The sketch
// (sketches/lightmap-padding-sketch.ts) also loads the model with lightMapUvCheck: 'error' and
// reports the refusal, so the check is shown to fire on the file.
import { createEngine } from '@null3d/engine';
import { changedShare, type Frame } from './lib/frame-difference';
import { run } from './lib/result';

/** The mean of the red, green and blue channels over the middle half of the frame. */
function middle({ width, height, pixels }: Frame): number {
	let sum = 0;
	let count = 0;
	for (let y = Math.floor(0.25 * height); y < Math.ceil(0.75 * height); y++)
		for (let x = Math.floor(0.25 * width); x < Math.ceil(0.75 * width); x++) {
			const at = 4 * (y * width + x);
			sum += (pixels[at] as number) + (pixels[at + 1] as number) + (pixels[at + 2] as number);
			count += 3;
		}
	return sum / count;
}

run('lightmap-padding', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	let ready: { refused?: string } | undefined;
	let settled = 0;
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/lightmap-padding-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onSketchMessage(name, data) {
			if (name === 'ready') ready = data as { refused?: string };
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
	await waitFor(() => ready !== undefined, 60_000, 'the sketch’s ready message');
	// A still scene settles once its light map is on the GPU: wait until a frame differs from the
	// one before only by the pixels that rounding moves, and take it.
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
	const padded = await steady();
	engine.postToSketch('off');
	await waitFor(() => settled >= 1, 60_000, 'the unpadded light map’s frame');
	// The second load's texture uploads after the sketch answers, so wait for it rather than reading
	// the padded frame twice.
	await engine.resident();
	const plain = await steady();
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		refused: ready?.refused,
		paddedMean: middle(padded),
		plainMean: middle(plain),
		failures,
	};
});
