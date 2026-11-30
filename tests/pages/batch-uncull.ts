// Turns a batch's culling off and on in turn, in every frame of play, and records what each drawn
// frame shows. The batch's rows sit behind the camera, and a vertex offset draws them in front of
// it, so a frame shows the rows exactly while culling leaves them in: an even frame, which turns
// culling off before it draws, draws them, and an odd frame leaves them out.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** The share of the frame's pixels that show the batch's red surface. */
function redShare(pixels: Uint8Array): number {
	let red = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		if ((pixels[i] ?? 0) > 128 && (pixels[i + 1] ?? 0) < 100 && (pixels[i + 2] ?? 0) < 100) red++;
	}
	return red / (pixels.length / 4);
}

/** The brightest red channel, the share of lit pixels and the middle pixel, for a diagnosis. */
function figures(pixels: Uint8Array) {
	let maxRed = 0;
	let lit = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		maxRed = Math.max(maxRed, pixels[i] ?? 0);
		if ((pixels[i] ?? 0) + (pixels[i + 1] ?? 0) + (pixels[i + 2] ?? 0) > 24) lit++;
	}
	const middle = pixels.length / 2;
	return {
		red: redShare(pixels),
		maxRed,
		lit: lit / (pixels.length / 4),
		middle: [...pixels.slice(middle, middle + 4)],
	};
}

run('batch-uncull', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/batch-uncull-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	await engine.firstFrame;
	// Before the sketch changes culling, the rows lie behind the camera and draw nothing.
	const before = figures((await engine.captureFrame()).pixels);
	const started = new Promise<number>((resolve) => {
		const off = engine.onSketchMessage((name, data) => {
			if (name !== 'started') return;
			off();
			resolve((data as { frame: number }).frame);
		});
	});
	engine.postToSketch('start');
	const start = await started;
	// Each drawn frame after the start reads the culling call that the frame before it made.
	const frames = new Map<number, ReturnType<typeof figures>>();
	const deadline = performance.now() + 8000;
	while (performance.now() < deadline) {
		const capture = await engine.captureFrame();
		if (capture.frame > start) frames.set(capture.frame, figures(capture.pixels));
		const after = [...frames.keys()];
		const odd = after.filter((frame) => frame % 2 === 1).length;
		const even = after.filter((frame) => frame % 2 === 0).length;
		if (odd >= 3 && even >= 3) break;
	}
	const capabilities = engine.capabilities;
	await engine.destroy();
	return {
		capabilities,
		before: before.red,
		beforeLit: before.lit,
		frames: [...frames].map(([frame, figures]) => ({
			frame,
			red: figures.red,
			lit: figures.lit,
		})),
		failures,
	};
});
