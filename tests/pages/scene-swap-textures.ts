// Swaps a scene in whose textures pass one frame's upload budget many times, twice in a row, and
// reads the first frame after each swap. The second scene gives every box another color, so a
// texture that the first scene left on the GPU cannot pass for its own. The page gives the color in
// the middle of each box, with what the scene's setup saw of its uploads.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** The texture of each box in the first scene, row by row from the top left. */
const COLORS = [
	[255, 0, 0],
	[0, 255, 0],
	[0, 0, 255],
	[255, 255, 0],
	[0, 255, 255],
	[255, 0, 255],
	[96, 96, 96],
	[255, 128, 0],
];
const COLUMNS = 4;

run('scene-swap-textures', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const uploads: unknown[] = [];
	const failures: string[] = [];
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/scene-swap-a-sketch.ts', import.meta.url),
		sketchData: { color: '#ff0000' },
		preset: 'low',
		maxPixelRatio: 1,
		onSketchMessage(name, message) {
			if (name === 'uploads') uploads.push(message);
		},
	});
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	await engine.firstFrame;

	const sketch = new URL('./sketches/scene-swap-textures-sketch.ts', import.meta.url);
	const expected = [COLORS, COLORS.toReversed()];
	const shown: number[][][] = [];
	for (const colors of expected) {
		await engine.swapScene({ sketch, sketchData: { colors, columns: COLUMNS } });
		const { width, height, pixels } = await engine.captureFrame();
		// The camera sees twice its distance times the tangent of half its angle, in meters.
		const tall = 2 * (4 - 0.1) * Math.tan(Math.PI / 6);
		const rows = COLORS.length / COLUMNS;
		shown.push(
			colors.map((_, k) => {
				const x = 2 * ((k % COLUMNS) - (COLUMNS - 1) / 2);
				const y = 2 * ((rows - 1) / 2 - Math.floor(k / COLUMNS));
				const column = Math.round(width / 2 + (x / tall) * height);
				const row = Math.round(height / 2 - (y / tall) * height);
				const at = (row * width + column) * 4;
				return [...pixels.subarray(at, at + 3)];
			}),
		);
	}
	return { ok: true, failures, uploads, expected, shown };
});
