// The bounce light's rest: how many draws a live frame records while the light draws, once it rests
// in a scene where it shows nowhere, and once a red wall brings it back. It also reads how red the
// floor before the wall is with the light back, and with the light off.
import { createEngine, type Engine } from '@null3d/engine';
import { progress, run } from './lib/result';

/** The seconds of one measurement. */
const WINDOW = 0.5;
/**
 * The most frames that a wait draws: the light rests after about 150 frames in which it shows
 * nowhere, and comes back within a look of 30 frames.
 */
const WAIT_FRAMES = 400;
/** The frames that the light takes to fade in whole, and a few more. */
const FADE_FRAMES = 40;
/** The floor before the wall, as shares of the picture. */
const PATCH = { left: 0.45, right: 0.55, top: 0.62, bottom: 0.68 };

/**
 * Plays until the draws of a frame fit `fits` in two measurements in a row with one count, or for
 * `frames` frames, and returns the last count. A measurement that holds the change itself mixes two
 * counts. The wait counts frames, because a software GPU draws a few of them a second.
 */
async function play(
	engine: Engine,
	frames: number,
	fits: (count: number) => boolean = () => false,
): Promise<number> {
	let last = Number.NaN;
	for (let drawn = 0; drawn < frames; ) {
		const metrics = await engine.measure(WINDOW);
		const count = metrics.drawCalls.median;
		if (count === last && fits(count)) break;
		last = count;
		drawn += metrics.frames;
	}
	return last;
}

/** The mean red of the floor's patch over its mean green, in 8-bit levels. */
async function redness(engine: Engine): Promise<number> {
	const { pixels, width, height } = await engine.captureFrame();
	let sum = 0;
	let count = 0;
	for (let y = Math.round(PATCH.top * height); y < PATCH.bottom * height; y++)
		for (let x = Math.round(PATCH.left * width); x < PATCH.right * width; x++) {
			const at = 4 * (y * width + x);
			sum += (pixels[at] as number) - (pixels[at + 1] as number);
			count++;
		}
	return sum / count;
}

run('bounce-rest', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/bounce-rest-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const tell = (message: string) =>
		new Promise<void>((resolve) => {
			const off = engine.onSketchMessage((name) => {
				if (name !== message) return;
				off();
				resolve();
			});
			engine.postToSketch(message);
		});
	await engine.firstFrame;
	// The light's pipelines build after the first frame, so a first measurement can come before some
	// of its steps draw. The most draws that two measurements in a row give are those with the light.
	let first = 0;
	const rested = await play(engine, WAIT_FRAMES, (count) => {
		const rests = count < first;
		first = Math.max(first, count);
		return rests;
	});
	progress(`the first frames drew ${first} times`);
	progress(`the light rests at ${rested} draws`);
	await tell('wall');
	const back = await play(engine, WAIT_FRAMES, (count) => count > first);
	progress(`the light is back at ${back} draws`);
	await play(engine, FADE_FRAMES);
	const lit = await redness(engine);
	await tell('off');
	await play(engine, 2);
	const unlit = await redness(engine);
	const tier = engine.capabilities.tier;
	const mode = engine.mode;
	await engine.destroy();
	return { tier, mode, first, rested, back, lit, unlit };
});
