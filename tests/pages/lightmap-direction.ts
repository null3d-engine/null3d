// The direction in a light map's second mip level: the page loads a split light map through the
// engine, whose radiance fills level 0 and whose varying direction fills level 1 at half the
// sides, with a normal map. It draws the same quads with a plain material and then with the
// material that names the light map's own texture as `lightMapDirection`, and requires the frames
// that the engine reads back to differ. A direction that never reached the shader, or a level that
// the texture store dropped, leaves the two frames equal and fails the page. It also returns to
// the plain material, whose frame must match the first. The sketch builds the light map in code
// (sketches/lightmap-direction-sketch.ts), so the test keeps no reference image.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** A channel that differs from another frame by more than this counts the pixel as changed. */
const CHANNEL_STEP = 4;
/** A frame that the page reads back, as the engine gives it. */
interface Frame {
	width: number;
	height: number;
	pixels: Uint8Array;
}
/** The sketch's first message: whether the direction shares the radiance's texture. */
interface Ready {
	sameTexture: boolean;
	width: number;
	height: number;
	direction: number;
}

/** The pixels of `frame` that differ from `other`'s by more than a step. */
function changed(frame: Frame, other: Frame): number {
	let count = 0;
	for (let at = 0; at < frame.pixels.length; at += 4)
		for (let c = 0; c < 3; c++)
			if (
				Math.abs((frame.pixels[at + c] as number) - (other.pixels[at + c] as number)) > CHANNEL_STEP
			) {
				count++;
				break;
			}
	return count;
}

run('lightmap-direction', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	let ready: Ready | undefined;
	let settled = 0;
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/lightmap-direction-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onSketchMessage(name, data) {
			if (name === 'ready') ready = data as Ready;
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

	// A still scene settles once the light map's texels reach the GPU: wait until a frame differs
	// from the one before only by the pixels that rounding moves, and take it. The captures wait
	// for a frame after the one before, so a material swap shows in the next frame that the page
	// reads.
	const steady = async (): Promise<Frame> => {
		let before = await engine.captureFrame();
		const until = performance.now() + 20_000;
		while (performance.now() < until) {
			const next = await engine.captureFrame();
			if (next.width === before.width && next.height === before.height) {
				const moved = changed(next, before) / (next.width * next.height);
				if (moved < 0.001) return next;
			}
			before = next;
		}
		return before;
	};

	const plain = await steady();
	engine.postToSketch('direction');
	await waitFor(() => settled >= 1, 60_000, 'the directional material’s frame');
	const directional = await steady();
	engine.postToSketch('plain');
	await waitFor(() => settled >= 2, 60_000, 'the plain material’s frame');
	const plainAgain = await steady();
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		pixels: plain.width * plain.height,
		sameTexture: ready?.sameTexture,
		directionBytes: ready?.direction,
		/** The share of the pixels that the direction moves. */
		directionShare: changed(directional, plain) / (plain.width * plain.height),
		/** The share that the plain material moves when it comes back: rounding alone. */
		returnShare: changed(plainAgain, plain) / (plain.width * plain.height),
		failures,
	};
});
