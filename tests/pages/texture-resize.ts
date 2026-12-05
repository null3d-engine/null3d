// Compares a progressive first map against the GPU's own level 1 of the same image, for an sRGB
// cutout and a linear normal map. The sketch draws each pair on two 32 x 32 quads: the full
// texture's quad samples level 1, and the progressive texture's quad samples its reduced first
// map. The page captures the first frame and compares the two regions, so the test states the
// largest and mean difference that the browser's resize leaves against the GPU's filtered level.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** The largest and mean absolute difference of two regions' colour channels, from 0 to 255. */
function difference(
	pixels: Uint8Array,
	width: number,
	left: number,
	right: number,
	top: number,
	size: number,
): { max: number; mean: number } {
	let max = 0;
	let total = 0;
	let count = 0;
	for (let row = 0; row < size; row++) {
		for (let column = 0; column < size; column++) {
			const a = 4 * ((top + row) * width + left + column);
			const b = 4 * ((top + row) * width + right + column);
			for (let channel = 0; channel < 3; channel++) {
				const delta = Math.abs((pixels[a + channel] as number) - (pixels[b + channel] as number));
				max = Math.max(max, delta);
				total += delta;
				count++;
			}
		}
	}
	return { max, mean: Math.round((total / count) * 10) / 10 };
}

run('texture-resize', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	let report: { frame: number; heldBack: number[]; uploaded: boolean[] } | undefined;
	let reported: () => void = () => {};
	const arrived = new Promise<void>((resolve) => {
		reported = resolve;
	});
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/texture-resize-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		preset: 'low',
		onSketchMessage(name, data) {
			if (name === 'first-frame') {
				report = data as { frame: number; heldBack: number[]; uploaded: boolean[] };
				reported();
			}
		},
	});
	await engine.firstFrame;
	// The capture is the frame after the first frame. The progressive full chains upload in that
	// frame and swap in the next, so the quads still show the reduced first maps.
	const capture = await engine.captureFrame();
	// The sketch's report of the first frame gives the levels that the first maps held back.
	await Promise.race([arrived, new Promise((resolve) => setTimeout(resolve, 2000))]);
	const mode = engine.mode;
	await engine.destroy();
	// The capture's first row is the canvas top. The world's y grows up from the bottom.
	const top = capture.height;
	const cutTop = top - 48;
	const normalTop = top - 96;
	return {
		mode,
		frame: capture.frame,
		report,
		/** The sRGB cutout: the full texture's level 1 against the reduced first map's level 0. */
		cutout: difference(capture.pixels, capture.width, 16, 64, cutTop, 32),
		/** The linear normal map, in the same layout one row of quads lower. */
		normal: difference(capture.pixels, capture.width, 16, 64, normalTop, 32),
	};
});
