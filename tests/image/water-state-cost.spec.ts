// The state grid pass's cost on each GPU path: one page load times the water with the solver
// running and with it off in alternating rounds, the surface reading the last state while off, so
// the difference of the frame's own GPU time is the grid's cost. The grid follows the preset's
// size row.
//
// It runs only with NULL3D_WATER_STATE_COST set, on a computer with a GPU of its own:
// NULL3D_WATER_STATE_COST=1 bun run test:browser -- water-state-cost.spec.ts.
// NULL3D_WATER_STATE_COST_GPUS names the paths, and NULL3D_WATER_STATE_COST_PRESET the preset.
import { expect, test } from '@playwright/test';
import {
	type CostResult,
	costTimeout,
	loadNow,
	sideLine,
	waitForQuiet,
} from '../lib/effect-cost.ts';
import { pageResult } from '../lib/page-result.ts';
import { TIMING_BROWSER } from '../lib/timing-browser.ts';

test.use(TIMING_BROWSER);

const PATHS = (process.env.NULL3D_WATER_STATE_COST_GPUS ?? 'webgpu,compat,webgl2').split(',');
const PRESETS = (process.env.NULL3D_WATER_STATE_COST_PRESET ?? 'low').split(',');

for (const gpu of PATHS)
	for (const preset of PRESETS)
		test(`the water state grid on ${gpu} at ${preset}, timed on and off`, async ({ page }) => {
			test.skip(
				!process.env.NULL3D_WATER_STATE_COST,
				'set NULL3D_WATER_STATE_COST to time the grid',
			);
			test.setTimeout(costTimeout(300_000));
			const loadBefore = await waitForQuiet();
			await page.setViewportSize({ width: 1920, height: 1080 });
			await page.goto(
				`effect-cost.html?effect=water-state&gpu=${gpu}&preset=${preset}&scale=1&fixed` +
					`&rounds=5&seconds=3&warm-up=15`,
			);
			const result = await pageResult<CostResult>(page, 200_000);
			expect(result.error).toBeUndefined();
			expect(result.failures).toEqual([]);
			const off = result.off.gpuMs;
			const on = result.on.gpuMs;
			expect(off).not.toBeNull();
			expect(on).not.toBeNull();
			console.log(
				[
					`WATER STATE ABLATION ${gpu} at ${preset}, load ${loadBefore} before and ${loadNow()} after`,
					sideLine('off', result.off, 3),
					sideLine('on', result.on, 3),
					`difference ${((on as number) - (off as number)).toFixed(3)} ms`,
					`on passes: ${(result.on.passes ?? []).map((p) => `${p.name} ${p.ms ?? 'none'}`).join(', ')}`,
					`off passes: ${(result.off.passes ?? []).map((p) => `${p.name} ${p.ms ?? 'none'}`).join(', ')}`,
				].join('\n'),
			);
			expect(Number.isFinite((on as number) - (off as number))).toBe(true);
		});
