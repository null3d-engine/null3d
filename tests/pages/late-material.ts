// Starts the late material sketch on the GPU path and with the depth passes that the switches ask
// for, lets the start's pipelines build, then asks the sketch to add a box with a new custom
// material, with no warm-up. It reads what the canvas shows, frame after frame, until the box shows.
// The box may be absent while its pipeline builds, and then the wall behind it must show: a pixel of
// the background's green is a hole, which a frame draws when it draws the box's depth and not the
// box. The engine's own capture waits for the pipelines that build, so it would never show one.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** How long each measurement of the start runs. */
const SECONDS = 0.5;
/** How long the box may take to show, in milliseconds. */
const SHOWS_WITHIN = 60_000;

/** Resolves at the next animation frame. */
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/**
 * The pixels of a picture that show one of the scene's pure colors, whose channels are full or
 * empty. The picture's dither moves a channel by a few steps, so each test leaves
 * room for it.
 */
function count(pixels: Uint8ClampedArray, color: readonly [number, number, number]): number {
	let found = 0;
	for (let at = 0; at < pixels.length; at += 4)
		if (color.every((channel, k) => Math.abs((pixels[at + k] as number) - channel) < 32)) found++;
	return found;
}

run('late-material', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/late-material-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const copy = new OffscreenCanvas(320, 180).getContext('2d', { willReadFrequently: true });
	if (!copy) throw new Error('the page has no 2D canvas');
	/** The pixels that the canvas shows now. */
	const shown = (): Uint8ClampedArray => {
		copy.drawImage(canvas, 0, 0, 320, 180);
		return copy.getImageData(0, 0, 320, 180).data;
	};
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	let settling = await engine.measure(SECONDS);
	for (let attempt = 0; attempt < 20 && settling.pipelines > 0; attempt++)
		settling = await engine.measure(SECONDS);
	await nextFrame();
	const before = shown();
	const wall = count(before, [255, 0, 0]);
	const holesBefore = count(before, [0, 255, 0]);
	const added = new Promise<void>((resolve) => {
		const off = engine.onSketchMessage((name) => {
			if (name !== 'added') return;
			off();
			resolve();
		});
	});
	engine.postToSketch('add');
	await added;
	const started = performance.now();
	let framesWithout = 0;
	let holes = 0;
	let box = 0;
	while (box === 0 && performance.now() - started < SHOWS_WITHIN) {
		await nextFrame();
		const pixels = shown();
		box = count(pixels, [255, 0, 255]);
		holes = Math.max(holes, count(pixels, [0, 255, 0]));
		if (box === 0) framesWithout++;
	}
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		wall,
		holesBefore,
		framesWithout,
		holes,
		box,
		failures,
	};
});
