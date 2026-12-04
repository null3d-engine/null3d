// Starts the engine live with the shared textures sketch. It measures the texture memory with
// engine.measure() before any level loads, with the finest level, with all three levels, with the
// last level alone, and once every level is gone.
import { createEngine, type TextureMemoryStats } from '@null3d/engine';
import { run } from './lib/result';

/** Seconds that each measurement runs: a few frames, so the newest frame has seen the step. */
const MEASURE_SECONDS = 0.25;
/** Measurements that the page takes, at most, until one holds a frame that published the figures. */
const MEASURE_ATTEMPTS = 20;
/**
 * Frames that a measurement sees after the sketch destroys levels. The thread that draws frees
 * their GPU textures some frames later, and a software GPU draws few frames a second.
 */
const FRAMES_AFTER_DESTROY = 8;

run('shared-textures', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const replies = new Map<string, (data: unknown) => void>();
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/shared-textures-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onSketchMessage: (name, data) => replies.get(name)?.(data),
	});
	const ask = (name: string) =>
		new Promise<unknown>((resolve) => {
			replies.set(name, resolve);
			engine.postToSketch(name);
		});
	// A software GPU under load can draw no frame in a short measurement, so the page measures
	// again until frames have published the figures.
	const figures = async (minFrames = 0): Promise<TextureMemoryStats> => {
		let frames = 0;
		for (let attempt = 0; attempt < MEASURE_ATTEMPTS; attempt++) {
			const measurement = await engine.measure(MEASURE_SECONDS);
			frames += measurement.frames;
			if (measurement.textures && frames >= minFrames) return measurement.textures;
		}
		throw new Error(`no frame published the texture figures in ${frames} frames`);
	};
	/** Asks the sketch for a step, waits for its textures, and measures. */
	const step = async (name: string, minFrames = 0) => {
		const recorded = await ask(name);
		await engine.texturesResident;
		return { recorded, figures: await figures(minFrames) };
	};
	await engine.firstFrame;
	await engine.texturesResident;
	const before = await figures();
	const one = await step('one');
	const three = await step('three');
	const twoGone = await step('two-gone', FRAMES_AFTER_DESTROY);
	const allGone = await step('all-gone', FRAMES_AFTER_DESTROY);
	const mode = engine.mode;
	await engine.destroy();
	return { mode, before, one, three, twoGone, allGone };
});
