// Draws one panel of text through the engine and measures it against the browser's own painting of
// the same text. The report gives the sharpness of the letters' edges as a share of the browser's,
// the largest difference of a channel, and what pure white shows as. `where`, `scale` and `bloom`
// go to the sketch (tests/pages/sketches/overlay-text-sketch.ts). With `where=both` the page only draws
// the two panels, for the docs' picture.
import { createEngine } from '@null3d/engine';
import { GROUND, PANEL, paintText, WHITE_SQUARE } from './lib/overlay-text';
import { run } from './lib/result';

/** The squared steps between neighbours along each row of the panel, summed over a channel. */
function edges(pixels: ArrayLike<number>, width: number, height: number): number {
	let sum = 0;
	for (let y = 0; y < height; y++)
		for (let x = 1; x < width; x++) {
			const at = 4 * (y * width + x) + 1;
			sum += ((pixels[at] as number) - (pixels[at - 4] as number)) ** 2;
		}
	return sum;
}

run('overlay-text', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const both = new URLSearchParams(location.search).get('where') === 'both';
	// Two panels, one above the other, need a canvas this tall.
	if (both) canvas.style.height = '276px';
	const sketch = new URL('./sketches/overlay-text-sketch.ts', import.meta.url);
	sketch.search = location.search;
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: devicePixelRatio,
	});
	await engine.firstFrame;
	await engine.presetChecked;
	let frame = await engine.captureFrame();
	for (let k = 0; k < 4; k++) frame = await engine.captureFrame();

	const ratio = frame.width / canvas.clientWidth;
	// The docs' picture of both panels keeps the engine running, and measures nothing.
	if (both) return { ratio };
	const [width, height] = [PANEL.width * ratio, PANEL.height * ratio];
	const reference = new OffscreenCanvas(width, height).getContext('2d');
	if (!reference) throw new Error('the page needs a 2D canvas');
	paintText(reference, ratio, GROUND);
	const browser = reference.getImageData(0, 0, width, height).data;
	const shown = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		const from = 4 * ((PANEL.top * ratio + y) * frame.width + PANEL.left * ratio);
		shown.set(frame.pixels.subarray(from, from + 4 * width), 4 * y * width);
	}
	const middle = 4 * ((WHITE_SQUARE * ratio * width) / 2 + width - (WHITE_SQUARE * ratio) / 2);
	const result = {
		tier: engine.capabilities.tier,
		ratio,
		edges: edges(shown, width, height) / edges(browser, width, height),
		furthest: shown.reduce((most, v, at) => Math.max(most, Math.abs(v - (browser[at] ?? 0))), 0),
		white: [...shown.subarray(middle, middle + 3)],
	};
	await engine.destroy();
	return result;
});
