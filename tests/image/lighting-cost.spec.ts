// What the scene's lighting check and report cost on the real engine, for D-453 and D-455: the boxes
// of tests/pages/sketches/lighting-cost-sketch.ts, 1,000 and 10,000 of them, lit only by 16 and by 128
// lamps whose ranges each cover a block of them, then by 16 lamps that cast shadows and the boxes
// that receive them. It prints, for each case, the median of a check with no change, of a check after
// a change, and of a report. It runs only with NULL3D_LIGHTING_COST set, in a quiet window:
// NULL3D_LIGHTING_COST=1 bun run test:browser -- lighting-cost.spec.ts --workers=1.
import { expect, test } from '@playwright/test';
import { COST_PAGE_MS, COST_TEST_MS, load, waitForQuietLoad } from '../lib/cost-runs.ts';
import { pageResult } from '../lib/page-result.ts';
import { TIMING_BROWSER } from '../lib/timing-browser.ts';

test.use(TIMING_BROWSER);

test.skip(!process.env.NULL3D_LIGHTING_COST, 'set NULL3D_LIGHTING_COST to time the lighting check');

/** A case's boxes and lamps, and the median of each timing. */
interface LightingCostCase {
	meshes: number;
	lamps: number;
	casting?: boolean;
	idleNs: number;
	checkMs: number;
	reportMs: number;
}

interface LightingCostResult {
	error?: string;
	tier: string;
	cases: LightingCostCase[];
}

test('the lighting check and report, over boxes that only lamps light', async ({ page }) => {
	test.setTimeout(COST_TEST_MS);
	await waitForQuietLoad();
	const loadBefore = load();
	await page.goto('lighting-cost.html');
	const result = await pageResult<LightingCostResult>(page, COST_PAGE_MS);
	expect(result.error).toBeUndefined();
	expect(result.cases).toHaveLength(6);
	console.log(
		[
			`${result.tier}, load ${loadBefore} before and ${load()} after`,
			...result.cases.map(
				(c) =>
					`${c.meshes} boxes, ${c.lamps} lamps${c.casting ? ' that cast shadows' : ''}: ` +
					`a check with no change ${c.idleNs.toFixed(1)} ns, ` +
					`a check after a change ${c.checkMs.toFixed(2)} ms, a report ${c.reportMs.toFixed(2)} ms`,
			),
		].join('\n'),
	);
});
