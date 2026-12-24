// Draws a striped bar that a sliding camera carries, with motion blur on, and reads the bar in many
// pictures in a row. The bar keeps its place in the image, so each picture must show it with the
// same sharp stripes. The bar's origin is at the camera's eye and sways through it, as a first-person
// weapon's does. Publishes the contrast of the sharpest picture, the most that a picture differed
// from that one, in levels of a channel on average, and how many pictures it read.
import { meanChange, startBlurPage } from './lib/motion-blur-page';
import { run } from './lib/result';

/** The display frames that the page reads, over several sways of the bar. */
const FRAMES = 120;
/** The part of the canvas inside the bar: its corner and its size, in pixels. */
const BAR = [160, 176, 160, 60] as const;

run('motion-blur-weapon', async () => {
	const { engine, frame, read } = await startBlurPage('?blur&weapon&shutter=2&max=0.2');
	const pictures: Uint8ClampedArray[] = [];
	while (pictures.length < FRAMES) {
		await frame();
		pictures.push(read(...BAR));
	}
	// The stripes' contrast: a smear lowers it, and a bar that is not in view has none.
	const contrasts = pictures.map((picture) => {
		let sum = 0;
		for (let at = 0; at < picture.length; at += 4) sum += picture[at + 1] ?? 0;
		const mean = sum / (picture.length / 4);
		let spread = 0;
		for (let at = 0; at < picture.length; at += 4)
			spread += Math.abs((picture[at + 1] ?? 0) - mean);
		return spread / (picture.length / 4);
	});
	const sharpest = pictures[contrasts.indexOf(Math.max(...contrasts))] ?? new Uint8ClampedArray();
	const changes = pictures.map((picture) => meanChange(picture, sharpest));
	return {
		mode: engine.mode,
		tier: engine.capabilities.tier,
		contrast: Math.max(...contrasts),
		change: Math.max(...changes),
		pictures: pictures.length,
	};
});
