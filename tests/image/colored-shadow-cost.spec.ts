// What tinted shadows cost on each GPU path at High and Low: the grid of casters of the
// colored-shadow-cost page, timed with the panes tinted red and untinted in turns
// (tests/pages/colored-shadow-cost.ts). It prints each side's medians and the tint pass's cost,
// for D-548. It runs only with NULL3D_COLORED_SHADOW_COST set, in a quiet window on a computer with
// a GPU of its own: NULL3D_COLORED_SHADOW_COST=1 bun run test:browser -- colored-shadow-cost.spec.ts.
// NULL3D_COLORED_SHADOW_GPUS and NULL3D_COLORED_SHADOW_PRESETS set the paths and presets, as lists.
import { expect, test } from '@playwright/test';
import {
	COST_PAGE_MS,
	COST_TEST_MS,
	type CostResult,
	costLine,
	load,
	type SideCost,
	waitForQuietLoad,
} from '../lib/cost-runs.ts';
import { pageResult } from '../lib/page-result.ts';
import { TIMING_BROWSER } from '../lib/timing-browser.ts';

test.use(TIMING_BROWSER);

test.skip(
	!process.env.NULL3D_COLORED_SHADOW_COST,
	'set NULL3D_COLORED_SHADOW_COST to time the tint pass',
);

const gpus = (process.env.NULL3D_COLORED_SHADOW_GPUS ?? 'webgpu,webgl2').split(',');
const presets = (process.env.NULL3D_COLORED_SHADOW_PRESETS ?? 'high,medium,low').split(',');
const roundsLine = (side: SideCost) =>
	side.gpuRoundsMs.length > 0
		? `GPU rounds: ${side.gpuRoundsMs.map((ms) => ms.toFixed(3)).join(', ')} ms`
		: 'GPU rounds: none';

for (const gpu of gpus)
	for (const preset of presets)
		test(`${gpu} at ${preset}: no tint and red tint in turns`, async ({ page }) => {
			test.setTimeout(COST_TEST_MS);
			await waitForQuietLoad();
			const loadBefore = load();
			await page.setViewportSize({ width: 1600, height: 900 });
			await page.goto(`colored-shadow-cost.html?gpu=${gpu}&preset=${preset}`);
			const result = await pageResult<CostResult & { off: SideCost; on: SideCost }>(
				page,
				COST_PAGE_MS,
			);
			expect(result.error).toBeUndefined();
			const cost =
				result.on.gpuMs !== null && result.off.gpuMs !== null
					? `${(result.on.gpuMs - result.off.gpuMs).toFixed(3)} ms GPU`
					: 'no GPU timer';
			const passes = (side: SideCost) =>
				side.passes.map((pass) => `${pass.name} ${pass.ms?.toFixed(3) ?? 'none'}`).join(', ');
			console.log(
				[
					`${result.tier} ${gpu} ${preset}, load ${loadBefore} before and ${load()} after`,
					costLine('no tint', result.off),
					roundsLine(result.off),
					`no tint passes: ${passes(result.off)}`,
					costLine('red tint', result.on),
					roundsLine(result.on),
					`red tint passes: ${passes(result.on)}`,
					`tint pass: ${cost}`,
				].join('\n'),
			);
			expect(result.failures).toEqual([]);
		});
