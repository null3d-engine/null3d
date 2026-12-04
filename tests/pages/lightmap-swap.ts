// Light maps swapped in place on a loaded model's materials (sketches/lightmap-swap-sketch.ts): the
// page reads the venue as loaded, after one light map, after a second light map in place, and
// after the same scene with a new material for each file material. Each step gives its frame,
// which the engine reads back, and the count of materials in use that `engine.measure` reports.
// The page gives how far the in-place frame lies from the new materials' frame, and from the
// frames before it, so the test can require a match that is not of two unlit frames.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** A channel that differs from another frame's by more than this counts the pixel as changed. */
const CHANNEL_STEP = 4;
/** A frame that the page reads back, as the engine gives it. */
interface Frame {
	width: number;
	height: number;
	pixels: Uint8Array;
}
/** The sketch's first message. */
interface Ready {
	files: number;
	made: number;
	scale: number;
}

/** The share of the pixels of `frame` that differ from `other`'s by more than a step. */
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
	return count / (frame.width * frame.height);
}

/** The largest difference of a color channel between two frames, in 8-bit steps. */
function largestStep(frame: Frame, other: Frame): number {
	let max = 0;
	for (let at = 0; at < frame.pixels.length; at += 4)
		for (let c = 0; c < 3; c++)
			max = Math.max(
				max,
				Math.abs((frame.pixels[at + c] as number) - (other.pixels[at + c] as number)),
			);
	return max;
}

run('lightmap-swap', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	let ready: Ready | undefined;
	const settled: string[] = [];
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/lightmap-swap-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onSketchMessage(name, data) {
			if (name === 'ready') ready = data as Ready;
			if (name === 'settled') settled.push(data as string);
		},
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;

	const waitFor = async (test: () => boolean, limitMs: number, what: string) => {
		const until = performance.now() + limitMs;
		while (!test()) {
			if (performance.now() > until) throw new Error(`${what} did not happen in ${limitMs} ms`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	};
	await waitFor(() => ready !== undefined, 60_000, 'the sketch’s ready message');

	// A still scene settles once its textures reach the GPU: wait until a frame differs from the one
	// before only by the pixels that rounding moves, and take it.
	const steady = async (): Promise<Frame> => {
		await engine.texturesResident;
		let before = await engine.captureFrame();
		const until = performance.now() + 20_000;
		while (performance.now() < until) {
			const next = await engine.captureFrame();
			if (next.width === before.width && next.height === before.height) {
				if (changed(next, before) < 0.001) return next;
			}
			before = next;
		}
		return before;
	};
	/** Runs a step of the sketch, then gives its steady frame and the materials in use after it. */
	const step = async (name?: string) => {
		if (name) {
			engine.postToSketch(name);
			await waitFor(() => settled.includes(name), 60_000, `the ${name} step`);
		}
		const frame = await steady();
		const { materials } = await engine.measure(0.25);
		return { frame, used: materials.used };
	};

	const loaded = await step();
	const lightA = await step('lightA');
	const lightB = await step('lightB');
	const again = await steady();
	const fresh = await step('fresh');
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		files: ready?.files,
		made: ready?.made,
		scale: ready?.scale,
		used: [loaded.used, lightA.used, lightB.used, fresh.used],
		/** The in-place frame against the new materials' frame. */
		freshShare: changed(lightB.frame, fresh.frame),
		freshStep: largestStep(lightB.frame, fresh.frame),
		/** The same scene read twice, with no change between: the frames' own noise. */
		againShare: changed(lightB.frame, again),
		againStep: largestStep(lightB.frame, again),
		/** How far each light map moves the frame: from the loaded frame, and from each other. */
		lightShare: changed(lightA.frame, loaded.frame),
		swapShare: changed(lightB.frame, lightA.frame),
		failures,
	};
});
