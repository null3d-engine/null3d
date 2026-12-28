// The clouds' shade under other suns, beside soft sun shadows, and past the distance that it reaches.
// Each check compares the light of the same places with the shade and without it, on both GPU paths.
import { expect, type Page, test } from '@playwright/test';
import { lightSquares } from '../lib/light-squares.ts';

/** The rows of squares from the picture's foot up that hold the land. */
const LAND_ROWS = 12;
/** The most of a shaded place's light that stays, and the most that shade may seem to add. */
const SHADED = 0.85;
const NO_BRIGHTER = 1.02;
/** How far apart two shares of the light may lie that count as the same. */
const SAME = 0.03;
/** How far the light may move where no cloud stands. */
const UNTOUCHED = 0.005;

/** The middle value of `values`. */
const median = (values: readonly number[]) =>
	[...values].sort((a, b) => a - b)[values.length >> 1] ?? Number.NaN;

/** The share of the light that the clouds leave to each square of land, in the scene that `query` sets. */
async function shareLeft(page: Page, gpu: string, query = '', shaded = query): Promise<number[]> {
	const light = (rest: string) =>
		lightSquares(page, gpu, `cloud-shadows-sketch.ts?${rest}`, LAND_ROWS);
	const open = await light(`${query}&shade=off`);
	return (await light(shaded)).map((sum, k) => sum / (open[k] ?? 1));
}

// A page here draws a cloud shadow map of 256 x 256 texels through the cloud march, which takes
// minutes on a software GPU; the cloud-shadows image tests compare these scenes there instead.
const softwareSkip = () =>
	test.skip(
		test.info().project.name.includes('swiftshader'),
		'a software GPU takes minutes over each shadow map page; the image tests check these scenes',
	);

for (const gpu of ['webgpu', 'webgl2']) {
	test(`clouds shade the land under a low, a high and an overhead sun on ${gpu}`, async ({
		page,
	}) => {
		softwareSkip();
		test.setTimeout(300_000);
		for (const sun of [15, 60, 90]) {
			const left = await shareLeft(page, gpu, `sun=${sun}`);
			expect(Math.min(...left), `${sun} degrees`).toBeLessThan(SHADED);
			expect(Math.max(...left), `${sun} degrees`).toBeLessThan(NO_BRIGHTER);
		}
	});

	test(`a layer without clouds takes no light under a low or a high sun on ${gpu}`, async ({
		page,
	}) => {
		softwareSkip();
		test.setTimeout(300_000);
		for (const sun of [4, 60]) {
			const left = await shareLeft(page, gpu, `clear&sun=${sun}`);
			expect(Math.min(...left), `${sun} degrees`).toBeGreaterThan(1 - UNTOUCHED);
			expect(Math.max(...left), `${sun} degrees`).toBeLessThan(1 + UNTOUCHED);
		}
	});

	test(`clouds shade land with soft sun shadows as land with hard ones on ${gpu}`, async ({
		page,
	}) => {
		softwareSkip();
		test.setTimeout(300_000);
		const hard = await shareLeft(page, gpu);
		const soft = await shareLeft(page, gpu, 'soft');
		expect(median(soft.map((share, k) => Math.abs(share - (hard[k] ?? 0))))).toBeLessThan(SAME);
	});

	test(`land past the shadows' distance takes one mean shade on ${gpu}`, async ({ page }) => {
		softwareSkip();
		test.setTimeout(300_000);
		const far = await shareLeft(page, gpu, '', 'distance=5');
		const mean = median(far);
		expect(mean).toBeGreaterThan(0.5);
		expect(mean).toBeLessThan(0.98);
		// Most of the picture is land that the sun lights. The rest is unlit or turned from the sun.
		const even = far.filter((share) => Math.abs(share - mean) < SAME);
		expect(even.length).toBeGreaterThan(far.length * 0.6);
	});
}
