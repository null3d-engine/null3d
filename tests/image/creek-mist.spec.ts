// Creek's mist draws the same picture whichever answer the GPU gives for a `clamp` whose low limit
// passes its high one. Where it did not, a phone jumped over the mist at the walls' foot and drew
// dark dots and darker rock there. The test draws the clouds round a pillar twice in hold mode, and
// the second time every `clamp` gives the middle one of its three values, as that phone's does.
import { expect, type Page, test } from '@playwright/test';
import { holdResult } from '../../packages/cli/src/page.js';
import { rewrittenClamps, takeMiddleOfCrossedClamps } from '../lib/crossed-clamps.ts';

const SKETCH = '/tests/pages/sketches/creek-mist-sketch.ts';
const DRAW_MS = 120_000;

/** The mist's picture on one GPU path, as the base64 text of its RGBA bytes. */
async function mist(page: Page, gpu: string): Promise<string> {
	await page.goto(
		`image.html?sketch=${SKETCH}&size=160x90&hold=0&preset=low&gpu=${gpu}&threads=off&render=main`,
	);
	const held = await holdResult(page, DRAW_MS);
	if (!held.ok) throw new Error(`the page held no frame: ${held.error}`);
	return held.pixels;
}

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`Creek's mist does not turn on how the GPU clamps between crossed limits on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(DRAW_MS * 2);
		const usual = await mist(page, gpu);
		await takeMiddleOfCrossedClamps(page);
		const middle = await mist(page, gpu);
		expect(await rewrittenClamps(page)).toBeGreaterThan(0);
		expect(middle === usual).toBe(true);
	});
