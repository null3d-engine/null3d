// What the sky's volumetric clouds cost the GPU on WebGPU at the High preset: the clouds' grain
// scene at 1280 x 720 (tests/pages/cloud-cost.ts), timed without clouds, with a still camera whose
// clouds have settled, with a camera that turns, so the march runs in every frame, and with a
// still camera under clouds that drift at the default cloud speed. It prints each state's GPU time
// per frame and each pass's, and the clouds' cost, a state's time less the clear sky's. It times
// the open sky, and the same view with a wall over three quarters of it, as buildings would stand
// in front of the clouds, for the flat keys' clouds and for the sketch's layered clouds, and the
// open sky over a sea of layered clouds from three kilometres up. It runs only with
// NULL3D_CLOUD_COST set, in a quiet window on a computer with a GPU of its own:
// NULL3D_CLOUD_COST=1 bun run test:browser -- cloud-cost.spec.ts --workers=1.
import { expect, test } from '@playwright/test';
import { costTimeout, loadNow, waitForQuiet } from '../lib/effect-cost.ts';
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
	states: Record<'clear' | 'still' | 'turning' | 'drifting', StateResult>;
}

/** The views that the test times. */
const VIEWS = [
	['open sky', 0],
	['a wall over three quarters of the view', 0.75],
] as const;

/**
 * The sketch's kinds of clouds: the flat keys' slab, its layers with `?layered`, and with `?sea`
 * its sea of layered clouds below a camera three kilometres up, which only the open sky times.
 */
const KINDS = [
	{ label: 'clouds', switch: '', views: VIEWS },
	{ label: 'layered clouds', switch: '&layered', views: VIEWS },
	{ label: 'sea of layered clouds', switch: '&sea', views: VIEWS.slice(0, 1) },
] as const;

for (const kind of KINDS)
	for (const [view, cover] of kind.views) {
		const name = `${kind.label}, ${view}`;
		test(`cloud-cost: the ${kind.label} GPU time on WebGPU at High, ${view}`, async ({ page }) => {
			test.setTimeout(costTimeout(PAGE_MS + 60_000));
			const load = await waitForQuiet();
			await page.goto(
				`/tests/pages/cloud-cost.html?gpu=webgpu&preset=high&target-fps=display&cover=${cover}${kind.switch}`,
			);
			const result = await pageResult<CostPage>(page, PAGE_MS);
			expect(result.error).toBeUndefined();
			const { clear, still, turning, drifting } = result.states;
			const line = (label: string, state: StateResult) =>
				`${label} ${state.gpuMs.toFixed(3)} ms (rounds ${state.rounds.map((ms) => ms.toFixed(3)).join(', ')}); passes ${Object.entries(
					state.passes,
				)
					.map(([pass, ms]) => `${pass} ${ms.toFixed(3)}`)
					.join(', ')}`;
			console.log(
				`CLOUDCOST ${name}: ${result.tier} ${result.preset}, load ${load} (now ${loadNow()})`,
			);
			console.log(`CLOUDCOST ${line('clear', clear)}`);
			console.log(`CLOUDCOST ${line('still', still)}`);
			console.log(`CLOUDCOST ${line('turning', turning)}`);
			console.log(`CLOUDCOST ${line('drifting', drifting)}`);
			const cost = (state: StateResult) => (state.gpuMs - clear.gpuMs).toFixed(3);
			console.log(
				`CLOUDCOST clouds: still ${cost(still)} ms, turning ${cost(turning)} ms, drifting ${cost(drifting)} ms`,
			);
			expect(result.preset).toBe('high');
		});
	}
