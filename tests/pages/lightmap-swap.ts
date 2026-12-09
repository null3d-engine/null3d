// Light maps swapped in place on a loaded model's materials (sketches/lightmap-swap-sketch.ts): the
// page reads the venue as loaded, after one light map, after a light map brightness, after a second
// light map in place, and after the same scene with a new material for each file material. Each
// step gives its frame, which the engine reads back, and the count of materials in use that
// `engine.measure` reports. The page gives how far the in-place frame lies from the new materials'
// frame, and from the frames before it, so the test can require a match that is not of two unlit
// frames.
import { createEngine } from '@null3d/engine';
import { changedShare, difference, type Frame } from './lib/frame-difference';
import { run } from './lib/result';

/** The largest step, in 8-bit values, by which two reads of one still scene differ. */
const NOISE_STEP = 1;
/** The sketch's first message. */
interface Ready {
	files: number;
	made: number;
	scale: number;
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

	// A still scene settles once its textures reach the GPU, and a light map that starts to draw
	// can move pixels by a step or two over the frames after that. Wait until two frames in a row
	// lie within the frames' own noise of a frame before them, in every channel, and take the last.
	const steady = async (): Promise<Frame> => {
		await engine.texturesResident;
		let anchor = await engine.captureFrame();
		let quiet = 0;
		const until = performance.now() + 120_000;
		while (performance.now() < until) {
			const next = await engine.captureFrame();
			const same = next.width === anchor.width && next.height === anchor.height;
			if (same && difference(next, anchor).max <= NOISE_STEP) {
				quiet++;
				if (quiet === 2) return next;
			} else {
				anchor = next;
				quiet = 0;
			}
		}
		return anchor;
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
	const bright = await step('bright');
	const lightB = await step('lightB');
	const again = await steady();
	const fresh = await step('fresh');
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		files: ready?.files,
		made: ready?.made,
		scale: ready?.scale,
		used: [loaded.used, lightA.used, bright.used, lightB.used, fresh.used],
		/** The in-place frame against the new materials' frame. */
		freshShare: changedShare(lightB.frame, fresh.frame),
		freshStep: difference(lightB.frame, fresh.frame).max,
		/** The same scene read twice, with no change between: the frames' own noise. */
		againShare: changedShare(lightB.frame, again),
		againStep: difference(lightB.frame, again).max,
		/**
		 * How far each light map moves the frame: from the loaded frame, and from the frame before it,
		 * and how far the brightness moves the first one.
		 */
		lightShare: changedShare(lightA.frame, loaded.frame),
		brightShare: changedShare(bright.frame, lightA.frame),
		swapShare: changedShare(lightB.frame, bright.frame),
		failures,
	};
});
