// What the sky's volumetric clouds cost the GPU on WebGPU at the High preset: the clouds' grain
// scene at 1280 x 720 (tests/pages/cloud-cost.ts), timed without clouds, with a still camera whose
// clouds have settled, and with a camera that turns, so the march runs in every frame. It prints
// each state's GPU time per frame and each pass's, and the clouds' cost, a state's time less the
// clear sky's. It runs only with NULL3D_CLOUD_COST set, in a quiet window on a computer with a GPU
// of its own: NULL3D_CLOUD_COST=1 bun run test:browser -- cloud-cost.spec.ts --workers=1.
import { expect, test } from '@playwright/test';
import { loadNow, waitForQuiet } from '../lib/effect-cost.ts';
import { pageResult } from '../lib/page-result.ts';
import { TIMING_BROWSER } from '../lib/timing-browser.ts';

test.use(TIMING_BROWSER);
test.skip(!process.env.NULL3D_CLOUD_COST, 'set NULL3D_CLOUD_COST to time the clouds');

/** The longest that the page's rounds may take. */
const PAGE_MS = 240_000;

interface StateResult {
	gpuMs: number;
	rounds: number[];
	passes: Record<string, number>;
}

interface CostPage {
	error?: string;
	tier: string;
	preset: string;
	states: Record<'clear' | 'still' | 'turning', StateResult>;
}

test('cloud-cost: the clouds GPU time on WebGPU at High', async ({ page }) => {
	test.setTimeout(PAGE_MS + 60_000);
	const load = await waitForQuiet();
	await page.goto('/tests/pages/cloud-cost.html?gpu=webgpu&preset=high&target-fps=display');
	const result = await pageResult<CostPage>(page, PAGE_MS);
	expect(result.error).toBeUndefined();
	const { clear, still, turning } = result.states;
	const line = (name: string, state: StateResult) =>
		`${name} ${state.gpuMs.toFixed(3)} ms (rounds ${state.rounds.map((ms) => ms.toFixed(3)).join(', ')}); passes ${Object.entries(
			state.passes,
		)
			.map(([pass, ms]) => `${pass} ${ms.toFixed(3)}`)
			.join(', ')}`;
	console.log(`CLOUDCOST ${result.tier} ${result.preset}, load ${load} (now ${loadNow()})`);
	console.log(`CLOUDCOST ${line('clear', clear)}`);
	console.log(`CLOUDCOST ${line('still', still)}`);
	console.log(`CLOUDCOST ${line('turning', turning)}`);
	console.log(
		`CLOUDCOST clouds: still ${(still.gpuMs - clear.gpuMs).toFixed(3)} ms, turning ${(turning.gpuMs - clear.gpuMs).toFixed(3)} ms`,
	);
	expect(result.preset).toBe('high');
});
