// The clouds' shade on the terrain add-on's ground. The terrain sketch draws the same hills with no
// shade, under a closed layer of cloud and under one with gaps. A closed layer must take light from
// the ground as a whole, a broken one must leave both shaded and sunlit ground, and no cloud may make a
// place brighter. On both GPU paths.
import { expect, type Page, test } from '@playwright/test';
import { lightSquares } from '../lib/light-squares.ts';

/** The rows of squares from the picture's foot up that hold ground alone. */
const GROUND_ROWS = 8;
/**
 * The most of the ground's light that a closed layer may leave, and the most of a shaded place's.
 * Ground that the hills hide from the sun keeps all of its light.
 */
const CLOSED_LEAVES = 0.75;
const SHADED = 0.8;
/** The least light of a place that no cloud shades, and the most that shade may seem to add. */
const SUNLIT = 0.98;
const NO_BRIGHTER = 1.02;

/** The light of each square of ground in the terrain sketch's picture, with `clouds` over it. */
const groundLight = (page: Page, gpu: string, clouds?: string) =>
	lightSquares(page, gpu, `terrain-sketch.ts${clouds ? `?clouds=${clouds}` : ''}`, GROUND_ROWS);

for (const gpu of ['webgpu', 'webgl2'])
	test(`clouds shade the terrain add-on's ground on ${gpu}`, async ({ page }) => {
		test.setTimeout(300_000);
		const open = await groundLight(page, gpu);
		const left = async (clouds: string) =>
			(await groundLight(page, gpu, clouds)).map((light, i) => light / (open[i] ?? 1));
		const closed = await left('closed');
		const mean = closed.reduce((sum, share) => sum + share, 0) / closed.length;
		expect(mean).toBeLessThan(CLOSED_LEAVES);
		expect(Math.max(...closed)).toBeLessThan(NO_BRIGHTER);
		const broken = await left('broken');
		expect(Math.min(...broken)).toBeLessThan(SHADED);
		expect(Math.max(...broken)).toBeGreaterThan(SUNLIT);
		expect(Math.max(...broken)).toBeLessThan(NO_BRIGHTER);
	});
