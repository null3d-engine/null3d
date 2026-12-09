// The probe grid's light, through a material's features and past an area light. Each case draws one
// sphere and a floor lit by the grid alone, or by nothing when the page turns it off, and the page
// captures the settled frame. It posts the mean of each of 8 x 6 blocks of each frame, so a test
// compares the grid's light block by block: with the grid, without it, and with a rectangle light
// 100 m away that reaches no surface. The bug: an area light anywhere, and the materials with a
// clear coat, a sheen, transmission, a bump map or parallax never take the grid's light.
import { createEngine } from '@null3d/engine';
import { changedShare, type Frame } from './lib/frame-difference';
import { run } from './lib/result';
import type { GridLightBugData } from './sketches/grid-light-bug-sketch';

/** The materials that the page draws in turn: the plain surface, then one feature above it. */
const MATERIALS = ['plain', 'coat', 'glass', 'bump', 'parallax'] as const;

/** The cases: each material with the grid and without it, then the plain surface by an area light. */
const CASES: GridLightBugData[] = [];
for (const material of MATERIALS) {
	CASES.push({ material, grid: true, area: false });
	CASES.push({ material, grid: false, area: false });
}
CASES.push({ material: 'plain', grid: true, area: true });
CASES.push({ material: 'plain', grid: false, area: true });

/** The blocks across and down that a frame's means take. */
const [COLUMNS, ROWS] = [8, 6];

/** A frame's mean luminance in each block of `COLUMNS` by `ROWS`, and over the whole frame. */
function blockMeans(frame: Frame): { mean: number; blocks: number[] } {
	const { width, height } = frame;
	const sums = new Float64Array(COLUMNS * ROWS);
	const counts = new Float64Array(COLUMNS * ROWS);
	let total = 0;
	for (let y = 0; y < height; y++) {
		const row = Math.min(ROWS - 1, Math.floor((y * ROWS) / height));
		for (let x = 0; x < width; x++) {
			const at = (y * width + x) * 4;
			const luma =
				0.2126 * (frame.pixels[at] as number) +
				0.7152 * (frame.pixels[at + 1] as number) +
				0.0722 * (frame.pixels[at + 2] as number);
			total += luma;
			const block = row * COLUMNS + Math.min(COLUMNS - 1, Math.floor((x * COLUMNS) / width));
			sums[block] = (sums[block] as number) + luma;
			counts[block] = (counts[block] as number) + 1;
		}
	}
	return {
		mean: total / (width * height),
		blocks: [...sums].map((sum, block) => sum / (counts[block] as number)),
	};
}

run('grid-light-bug', async () => {
	const original = document.querySelector('canvas');
	if (!original) throw new Error('the page has no canvas');
	const host = original.parentElement ?? document.body;
	original.remove();
	const cases: (GridLightBugData & { mean: number; blocks: number[] })[] = [];
	let tier = '';
	let [width, height] = [0, 0];
	for (const data of CASES) {
		// A canvas takes no new engine once a stop left its worker behind, and a slow renderer may
		// miss the stop's grace, so each case draws on a canvas of its own.
		const canvas = document.createElement('canvas');
		host.appendChild(canvas);
		const engine = await createEngine({
			canvas,
			sketch: new URL('./sketches/grid-light-bug-sketch.ts', import.meta.url),
			sketchData: data,
			maxPixelRatio: 1,
			antialias: 'none',
		});
		tier = engine.capabilities.tier;
		await engine.firstFrame;
		await engine.presetChecked;
		await engine.texturesResident;
		const limit = performance.now() + 120_000;
		let before = await engine.captureFrame();
		for (let repeats = 0; repeats < 3; ) {
			if (performance.now() > limit) throw new Error('the frame did not settle in 120 s');
			const next = await engine.captureFrame();
			const same =
				next.width === before.width &&
				next.height === before.height &&
				changedShare(next, before) < 0.001;
			repeats = same ? repeats + 1 : 0;
			before = next;
		}
		[width, height] = [before.width, before.height];
		cases.push({ ...data, ...blockMeans(before) });
		await engine.destroy();
		canvas.remove();
	}
	return { tier, width, height, cases };
});
