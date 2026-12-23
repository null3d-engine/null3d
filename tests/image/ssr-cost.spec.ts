// What screen-space reflections' trace costs the GPU on WebGPU at the High preset, at half and at a
// quarter of the render size, beside ambient occlusion and bounce light that hold the screen
// texture's grid at half (tests/pages/ssr-cost.ts). It prints each scale's GPU time per frame and
// each pass's, and what the quarter saves. The governor's reflection step takes the quarter to cut
// the frame's cost, so the quarter must cost less. It runs only with NULL3D_SSR_COST set, in a quiet
// window on a computer with a GPU of its own:
// NULL3D_SSR_COST=1 bun run test:browser -- ssr-cost.spec.ts --workers=1.
import { expect, test } from '@playwright/test';
import { costTimeout, loadNow, waitForQuiet } from '../lib/effect-cost.ts';
import { pageResult } from '../lib/page-result.ts';
import { TIMING_BROWSER } from '../lib/timing-browser.ts';

test.use(TIMING_BROWSER);
test.skip(!process.env.NULL3D_SSR_COST, 'set NULL3D_SSR_COST to time the reflections');

/** The longest that the page's rounds may take. */
const PAGE_MS = 180_000;

interface ScaleResult {
	gpuMs: number;
	rounds: number[];
	passes: Record<string, number>;
}

interface CostPage {
	error?: string;
	tier: string;
	preset: string;
	scales: Record<'0.5' | '0.25', ScaleResult>;
}

test('ssr-cost: the reflections trace a quarter for less than a half on WebGPU at High', async ({
	page,
}) => {
	test.setTimeout(costTimeout(PAGE_MS + 60_000));
	const load = await waitForQuiet();
	await page.goto('/tests/pages/ssr-cost.html?gpu=webgpu&preset=high&target-fps=display');
	const result = await pageResult<CostPage>(page, PAGE_MS);
	expect(result.error).toBeUndefined();
	const half = result.scales['0.5'];
	const quarter = result.scales['0.25'];
	const line = (label: string, state: ScaleResult) =>
		`${label} ${state.gpuMs.toFixed(3)} ms (rounds ${state.rounds.map((ms) => ms.toFixed(3)).join(', ')}); passes ${Object.entries(
			state.passes,
		)
			.map(([pass, ms]) => `${pass} ${ms.toFixed(3)}`)
			.join(', ')}`;
	console.log(`SSRCOST ${result.tier} ${result.preset}, load ${load} (now ${loadNow()})`);
	console.log(`SSRCOST ${line('half', half)}`);
	console.log(`SSRCOST ${line('quarter', quarter)}`);
	console.log(`SSRCOST the quarter saves ${(half.gpuMs - quarter.gpuMs).toFixed(3)} ms a frame`);
	expect(result.preset).toBe('high');
	expect(quarter.gpuMs).toBeLessThan(half.gpuMs);
});
