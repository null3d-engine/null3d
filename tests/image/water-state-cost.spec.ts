// The state grid pass's cost on each GPU path, as an on/off ablation in separate page loads: one
// load draws the water with the solver running, the next with it off and the surface reading the
// last state, so the difference of the frame's own GPU time is the grid's cost.
//
// It runs only with NULL3D_WATER_STATE_COST set, on a computer with a GPU of its own:
// NULL3D_WATER_STATE_COST=1 bun run test:browser -- water-state-cost.spec.ts.
// NULL3D_WATER_STATE_COST_GPUS names the paths, and NULL3D_WATER_STATE_COST_PRESET the preset.
import { expect, test } from '@playwright/test';
import { costTimeout, loadNow, waitForQuiet } from '../lib/effect-cost.ts';
import { pageResult } from '../lib/page-result.ts';
import { TIMING_BROWSER } from '../lib/timing-browser.ts';

test.use(TIMING_BROWSER);

interface Side {
	gpuMs: number | null;
	intervalMs: number | null;
}

interface AblationResult {
	error?: string;
	tier: string;
	off: Side;
	on: Side;
	failures: string[];
}

const PATHS = (process.env.NULL3D_WATER_STATE_COST_GPUS ?? 'webgpu,compat,webgl2').split(',');
const PRESET = process.env.NULL3D_WATER_STATE_COST_PRESET ?? 'low';

for (const gpu of PATHS)
	test(`the water state grid on ${gpu} at ${PRESET}, as an on/off ablation`, async ({ page }) => {
		test.skip(!process.env.NULL3D_WATER_STATE_COST, 'set NULL3D_WATER_STATE_COST to time the grid');
		test.setTimeout(costTimeout(300_000));
		const loadBefore = await waitForQuiet();
		await page.setViewportSize({ width: 1920, height: 1080 });
		const frame = async (which: 'off' | 'on'): Promise<number> => {
			await page.goto(
				`effect-cost.html?effect=water-state&gpu=${gpu}&preset=${PRESET}&scale=1&fixed` +
					`&sides=${which}&rounds=1&seconds=5&warm-up=15`,
			);
			const result = await pageResult<AblationResult>(page, 200_000);
			expect(result.error).toBeUndefined();
			expect(result.failures).toEqual([]);
			const figure = which === 'on' ? result.on.gpuMs : result.off.gpuMs;
			expect(figure).not.toBeNull();
			return figure as number;
		};
		const off = await frame('off');
		const on = await frame('on');
		console.log(
			`WATER STATE ABLATION ${gpu} at ${PRESET}: off ${off.toFixed(3)} ms, on ${on.toFixed(3)} ms, difference ${(on - off).toFixed(3)} ms; load ${loadBefore} before and ${loadNow()} after`,
		);
		expect(Number.isFinite(on - off)).toBe(true);
	});
