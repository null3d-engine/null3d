// The volumetric fog's light at a sea's horizon. Past the reach of its grid, the fog adds the sun's
// light without shadows. The sea that reaches to the far plane takes it, and the sky behind the sea
// takes it at the share of the fog that the scene gives the background. With the whole share the two
// must meet: a sky without that light leaves the sea's last row as a bright line. Higher up the sky
// must keep its color, and a strength over 1 must not brighten the far sea more than its rays do.
// The page draws the same view with and without the light, at strengths of 1, 3 and 6, under a low
// sun and a low moon (tests/pages/shaft-horizon.ts). The test needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	tier: string;
	hdr: boolean;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 40_000;
/** The volumetric fog's strengths that the test draws. */
const STRENGTHS = [1, 3, 6];
/** Each light, with the exposure in thousandths that keeps its strongest fog below white. */
const LIGHTS = [
	{ light: 'sun', exposure: 60 },
	{ light: 'moon', exposure: 500 },
];
/**
 * The rows under the view's middle that hold the sky's last whole row and the sea's first. A
 * multisampled depth gives each row's distance at one sample, up to half a row off the middle, and
 * WebGL2 gives another sample than WebGPU. Close to the horizon that is a tenth of the distance.
 */
const SKY_ROW = 3;
const SEA_ROW = 5;
/** The row 15 degrees over the horizon, in a view 40 degrees and 480 rows high. */
const HIGH_ROW = -177;
/** The most that the light from past the grid may change the sky there, as a share. */
const HIGH_CHANGE = 0.05;
/** The most that the fog's light on the sky may differ from its light on the sea, as a share. */
const APART = 0.12;

const linear = (level: number) => {
	const value = level / 255;
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

/** The mean linear light of the row `offset` pixels under the view's middle. */
function row({ width, height, pixels }: Frame, offset: number): number {
	const bytes = Buffer.from(pixels, 'base64');
	const first = (height / 2 + offset) * width * 4;
	let sum = 0;
	for (let x = 0; x < width; x++)
		for (let c = 0; c < 3; c++) sum += linear(bytes[first + x * 4 + c] as number);
	return sum / (width * 3);
}

async function draw(page: Page, gpu: string, query: string): Promise<Frame> {
	await page.goto(`shaft-horizon.html?gpu=${gpu}&hold=0&${query}`);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return frame;
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const { light, exposure } of LIGHTS) {
		const at = (page: Page, strength: number, more = '') =>
			draw(page, gpu, `light=${light}&exposure=${exposure}&strength=${strength * 10}${more}`);

		test(`the fog's light meets at the horizon of a sea under a low ${light} on ${gpu}`, async ({
			page,
		}) => {
			// The dark view and the three strengths: four page loads, each waiting at most PAGE_MS.
			test.setTimeout((1 + STRENGTHS.length) * PAGE_MS);
			const dark = await at(page, 0);
			test.skip(!dark.hdr, 'this GPU path draws no volumetric fog');
			const added = (frame: Frame, offset: number) => row(frame, offset) - row(dark, offset);
			for (const strength of STRENGTHS) {
				const frame = await at(page, strength);
				const sky = added(frame, SKY_ROW);
				const sea = added(frame, SEA_ROW);
				console.log(
					`SHAFTHORIZON ${light} ${gpu} ${strength} sky ${sky.toFixed(4)} sea ${sea.toFixed(4)}`,
				);
				expect(sea).toBeGreaterThan(0.01);
				expect(Math.abs(sky / sea - 1)).toBeLessThan(APART);
			}
		});

		test(`the fog's light stays low in the sky above a sea under a low ${light} on ${gpu}`, async ({
			page,
		}) => {
			// Five page loads, each waiting at most PAGE_MS.
			test.setTimeout(5 * PAGE_MS);
			const dark = await at(page, 0);
			test.skip(!dark.hdr, 'this GPU path draws no volumetric fog');
			// A sky that takes no fog keeps the light of the grid alone, far below the sea's.
			const bare = await at(page, 3, '&background=0');
			const plain = await at(page, 0, '&background=0');
			const kept = row(bare, SKY_ROW) - row(plain, SKY_ROW);
			// The grid's light is the same with and without the background's share.
			const bareAtOne = await at(page, 1, '&background=0');
			const near = row(bareAtOne, HIGH_ROW) - row(plain, HIGH_ROW);
			const high = row(await at(page, 1), HIGH_ROW) - row(dark, HIGH_ROW) - near;
			const change = high / (row(dark, HIGH_ROW) + near);
			console.log(`SHAFTHORIZON ${light} ${gpu} high sky changes by ${change.toFixed(4)}`);
			expect(Math.abs(change)).toBeLessThan(HIGH_CHANGE);
			expect(kept).toBeLessThan(0.4 * (row(bare, SEA_ROW) - row(plain, SEA_ROW)));
		});
	}
