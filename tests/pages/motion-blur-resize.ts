// Draws a still scene with motion blur on, and turns its canvas between a wide and a narrow shape
// while it reads every picture that the canvas shows. Nothing in the scene moves, so each picture
// must be the settled picture of its shape. Publishes, for each shape, the most that a picture
// differed from the settled one after it, in levels of a channel on average, and how many pictures
// it read.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** The canvas's CSS widths, in the order that the page sets them. */
const WIDTHS = [300, 480];
/** How often the page sets each width. */
const ROUNDS = 5;
/** Pictures to read after each resize, in display frames. */
const FRAMES = 20;
const HEIGHT = 270;

run('motion-blur-resize', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/motion-blur-sketch.ts', import.meta.url);
	sketch.search = '?blur&still&shutter=4&max=0.2';
	let settled = () => {};
	const blurs = new Promise<void>((resolve) => {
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
	engine.postToSketch('blur');
	await blurs;

	const context = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
	if (!context) throw new Error('the browser has no 2D canvas');
	const read = () => {
		const { width, height } = canvas;
		context.canvas.width = width;
		context.canvas.height = height;
		context.drawImage(canvas, 0, 0);
		return context.getImageData(0, 0, width, height).data;
	};
	const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
	const shapes = WIDTHS.map((width) => ({ width, change: 0, pictures: 0 }));
	for (let round = 0; round < ROUNDS; round++)
		for (const shape of shapes) {
			canvas.style.width = `${shape.width}px`;
			const pictures: Uint8ClampedArray[] = [];
			while (pictures.length < FRAMES) {
				await frame();
				if (canvas.width !== shape.width || canvas.height !== HEIGHT) continue;
				const picture = read();
				// The browser clears a canvas that it has just resized, until the next picture shows.
				if (picture.some((value, at) => at % 4 !== 3 && value > 0)) pictures.push(picture);
			}
			const settledPicture = pictures[FRAMES - 1] ?? new Uint8ClampedArray();
			for (const picture of pictures) {
				let sum = 0;
				for (let at = 0; at < picture.length; at++)
					sum += Math.abs((picture[at] ?? 0) - (settledPicture[at] ?? 0));
				shape.change = Math.max(shape.change, sum / picture.length);
			}
			shape.pictures += pictures.length;
		}
	return { mode: engine.mode, tier: engine.capabilities.tier, shapes };
});
