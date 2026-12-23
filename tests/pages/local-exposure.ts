// Turns local exposure on and off over a still picture with automatic exposure and bloom, and
// compares the canvas each time. The black panel shows bloom's glow alone, since a gain leaves black
// black. So the panel changes only if bloom or the automatic exposure's meter reads the picture that
// local exposure corrected. Publishes the mean change of the panel, of the dark wall and of the whole
// picture once local exposure is off again, in levels of a channel, and the panel's own light.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** The parts of the canvas inside the black panel and inside the dark wall: corner and size. */
const PANEL = [372, 84, 56, 92] as const;
const WALL = [20, 60, 80, 80] as const;
/** The display frames that a picture gets to settle. */
const SETTLE_FRAMES = 20;

/** The mean difference of two pictures of one size, in levels of a channel. */
function meanChange(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
	let sum = 0;
	for (let at = 0; at < a.length; at++) sum += Math.abs((a[at] ?? 0) - (b[at] ?? 0));
	return sum / a.length;
}

run('local-exposure', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/local-exposure-sketch.ts', import.meta.url);
	sketch.search = '?auto&bloom';
	let settled = () => {};
	const draws = new Promise<void>((resolve) => {
		settled = resolve;
	});
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		onSketchMessage: (name) => {
			if (name === 'settled') settled();
		},
	});
	await engine.firstFrame;
	await engine.presetChecked;
	const context = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', {
		willReadFrequently: true,
	});
	if (!context) throw new Error('the browser has no 2D canvas');
	/** The canvas's picture after some more frames: the whole of it, the panel and the wall. */
	const picture = async () => {
		for (let k = 0; k < SETTLE_FRAMES; k++)
			await new Promise((resolve) => requestAnimationFrame(resolve));
		context.drawImage(canvas, 0, 0);
		const read = (x: number, y: number, width: number, height: number) =>
			context.getImageData(x, y, width, height).data;
		return {
			whole: read(0, 0, canvas.width, canvas.height),
			panel: read(...PANEL),
			wall: read(...WALL),
		};
	};
	const before = await picture();
	engine.postToSketch('local');
	await draws;
	const corrected = await picture();
	engine.postToSketch('local-off');
	const after = await picture();
	const black = new Uint8ClampedArray(before.panel.length).map((_, at) => (at % 4 === 3 ? 255 : 0));
	return {
		mode: engine.mode,
		tier: engine.capabilities.tier,
		glow: meanChange(before.panel, black),
		panel: meanChange(before.panel, corrected.panel),
		wall: meanChange(before.wall, corrected.wall),
		off: meanChange(before.whole, after.whole),
	};
});
