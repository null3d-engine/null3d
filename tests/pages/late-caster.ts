// Starts the late caster sketch on the GPU path that the switches ask for, lets the start's
// pipelines build, then asks the sketch to add a box that casts a shadow, with no warm-up. It counts
// the dark floor pixels before the box comes and after the frames have run on for a while, and the
// draws that the frames skipped meanwhile: the box's shadow must come once its pipeline is built.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** How long each measurement runs. */
const SECONDS = 0.5;
/** How long the frames run on after the box comes, for its pipelines to build. */
const AFTER_SECONDS = 3;
/** The added box's color in the capture: unlit magenta. */
const MAGENTA = [255, 0, 255];

/** The pixels of a capture that are neither the box nor near the floor's lit color. */
function darkPixels(pixels: Uint8Array, lit: number): number {
	let dark = 0;
	for (let at = 0; at < pixels.length; at += 4) {
		const [r, g, b] = [pixels[at] as number, pixels[at + 1] as number, pixels[at + 2] as number];
		if (r === MAGENTA[0] && g === MAGENTA[1] && b === MAGENTA[2]) continue;
		// The floor is gray, so a shadowed texel keeps its hue and loses most of its light.
		if (Math.abs(r - g) < 12 && Math.abs(g - b) < 12 && g < lit * 0.6) dark++;
	}
	return dark;
}

/** The brightest gray of a capture: the lit floor. */
function litGray(pixels: Uint8Array): number {
	let lit = 0;
	for (let at = 0; at < pixels.length; at += 4) {
		const [r, g, b] = [pixels[at] as number, pixels[at + 1] as number, pixels[at + 2] as number];
		if (Math.abs(r - g) < 12 && Math.abs(g - b) < 12) lit = Math.max(lit, g);
	}
	return lit;
}

run('late-caster', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/late-caster-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	// The start's pipelines build behind the first frame: wait for a window with no builds.
	let settling = await engine.measure(SECONDS);
	for (let attempt = 0; attempt < 20 && settling.pipelines > 0; attempt++)
		settling = await engine.measure(SECONDS);
	const before = await engine.captureFrame();
	const lit = litGray(before.pixels);
	const added = new Promise<void>((resolve) => {
		const off = engine.onSketchMessage((name) => {
			if (name !== 'added') return;
			off();
			resolve();
		});
	});
	const after = engine.measure(AFTER_SECONDS);
	engine.postToSketch('add');
	await added;
	const play = await after;
	const capture = await engine.captureFrame();
	let magenta = 0;
	for (let at = 0; at < capture.pixels.length; at += 4)
		if (
			capture.pixels[at] === MAGENTA[0] &&
			capture.pixels[at + 1] === MAGENTA[1] &&
			capture.pixels[at + 2] === MAGENTA[2]
		)
			magenta++;
	const mode = engine.mode;
	await engine.destroy();
	return {
		mode,
		tier: engine.capabilities.tier,
		lit,
		darkBefore: darkPixels(before.pixels, lit),
		darkAfter: darkPixels(capture.pixels, lit),
		magenta,
		addedPipelines: play.pipelines,
		skippedDraws: play.skippedDraws,
		failures,
	};
});
