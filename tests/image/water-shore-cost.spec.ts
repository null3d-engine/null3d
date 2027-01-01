// The shore's cost on each GPU path, as an on/off ablation in separate page loads: one load draws
// the sea with its shore, the next the same sea without one, so the difference of the frame's own
// GPU time is the shore's cost. It runs only with NULL3D_WATER_SHORE_COST set, on a computer with
// a GPU of its own: NULL3D_WATER_SHORE_COST=1 bun run test:browser -- water-shore-cost.spec.ts.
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

const PATHS = (process.env.NULL3D_WATER_SHORE_COST_GPUS ?? 'webgpu,compat,webgl2').split(',');
const PRESET = process.env.NULL3D_WATER_SHORE_COST_PRESET ?? 'low';

for (const gpu of PATHS)
	test(`the shore on ${gpu} at ${PRESET}, as an on/off ablation`, async ({ page }) => {
		test.skip(
			!process.env.NULL3D_WATER_SHORE_COST,
			'set NULL3D_WATER_SHORE_COST to time the shore',
		);
		test.setTimeout(costTimeout(2 * 200_000));
		const loadBefore = await waitForQuiet();
		await page.setViewportSize({ width: 1920, height: 1080 });
		const frame = async (which: 'off' | 'on'): Promise<number> => {
			await page.goto(
				`effect-cost.html?effect=water-shore&gpu=${gpu}&preset=${PRESET}&scale=1&fixed` +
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
			`WATER SHORE ABLATION ${gpu} at ${PRESET}: off ${off.toFixed(3)} ms, on ${on.toFixed(3)} ms, difference ${(on - off).toFixed(3)} ms; load ${loadBefore} before and ${loadNow()} after`,
		);
		expect(Number.isFinite(on - off)).toBe(true);
	});
