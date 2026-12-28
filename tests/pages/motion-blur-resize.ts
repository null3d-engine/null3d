// Draws a still scene with motion blur on, and turns its canvas between a wide and a narrow shape
// while it reads every picture that the canvas shows. Nothing in the scene moves, so each picture
// must be the settled picture of its shape. Publishes, for each shape, the most that a picture
// differed from the settled one after it, in levels of a channel on average, and how many pictures
// it read. `?light` draws fewer turns and frames, for the software GPU.
import { meanChange, startBlurPage } from './lib/motion-blur-page';
import { run } from './lib/result';

/** The canvas's CSS widths, in the order that the page sets them. */
const WIDTHS = [300, 480];
/** Fewer turns when the page asks for the lighter check, as the software GPU does. */
const LIGHT = new URLSearchParams(location.search).has('light');
/** How often the page sets each width. */
const ROUNDS = LIGHT ? 2 : 5;
/** Pictures to read after each resize, in display frames. */
const FRAMES = LIGHT ? 10 : 20;
const HEIGHT = 270;

run('motion-blur-resize', async () => {
	const { engine, canvas, frame, read } = await startBlurPage('?blur&still&shutter=4&max=0.2');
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
			for (const picture of pictures)
				shape.change = Math.max(shape.change, meanChange(picture, settledPicture));
			shape.pictures += pictures.length;
		}
	return { mode: engine.mode, tier: engine.capabilities.tier, shapes };
});
