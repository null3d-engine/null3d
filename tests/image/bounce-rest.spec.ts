// The screen-space bounce light rests while it shows nowhere (D-284). A live scene of an open floor
// first draws the light's steps, then leaves them out: the trace, the two denoises and the color
// copy, four draws a frame. A red wall that comes up brings them back, and its light reaches the
// floor. Held frames never rest, so the image tests draw the light as it is.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** The draws of the light's own steps: the trace, the two denoises and the color copy. */
const LIGHT_DRAWS = 4;
/** The least that the wall's light reddens the floor before it, in 8-bit levels. */
const REDDENS = 3;

interface RestPage {
	error?: string;
	tier: string;
	first: number;
	rested: number;
	back: number;
	lit: number;
	unlit: number;
}

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`the bounce light rests over an open floor and comes back with a red wall, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(200_000);
		// The check of what occlusion culling saves can turn that culling's own draw off.
		await page.goto(`bounce-rest.html?gpu=${gpu}&preset=high&occlusion-check=off`);
		const result = await pageResult<RestPage>(page, 190_000);
		expect(result.error).toBeUndefined();
		expect(result.tier).toBe(gpu);
		expect(result.first - result.rested).toBe(LIGHT_DRAWS);
		expect(result.back).toBeGreaterThan(result.first);
		expect(result.lit - result.unlit).toBeGreaterThan(REDDENS);
	});
