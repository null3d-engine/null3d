// The frame paths of the wind and of the particles allocate nothing. A page runs what a frame calls in
// loops of its own, on the page's own thread, while the engine is paused so no sketch frame runs
// beside them. Chrome's heap profiler samples many frames, called one at a time, once Chrome has
// optimized them (tests/lib/allocations.ts), and finds no allocation in the add-ons' own code.
import { expect, type Page, test } from '@playwright/test';
import { placesByFrame } from '../lib/allocations.ts';
import { ALONE } from '../lib/alone.ts';
import { pageResult } from '../lib/page-result.ts';

/**
 * The add-ons' own code, the engine's particle buffer that they fill, and the loops that call it: where the browser inlines a call, the profiler
 * charges the call's objects to the caller.
 */
const COUNTED =
	/\/packages\/(?:wind|particles)\/src\/|\/packages\/engine\/src\/scene\/particles\.ts|\/tests\/pages\/sketches\/air-frame-loop-sketch\.ts/;

/** The loops, with the page's count of the calls into the module and the function that a frame calls. */
const LOOPS = [
	{
		name: 'the wind’s update',
		loop: '__null3dWindFrameLoop',
		count: '__null3dWindModuleCalls',
		calls: { update: 1 },
	},
	{
		name: 'a read of the wind at one place',
		loop: '__null3dWindSampleFrameLoop',
		count: '__null3dWindModuleCalls',
		calls: { sample: 1 },
	},
	{
		name: 'a particle system’s update',
		loop: '__null3dParticlesFrameLoop',
		count: '__null3dParticlesModuleCalls',
		calls: { frame: 1, invert: 1 },
	},
] as const;

/** How often one more frame of a loop calls each of the module's functions. */
const calledInModule = (page: Page, loop: string, count: string): Promise<unknown> =>
	page.evaluate(
		({ loop, count }) => {
			const scope = globalThis as unknown as Record<string, (argument: unknown) => unknown>;
			return scope[count]?.(() => scope[loop]?.(1));
		},
		{ loop, count },
	);

for (const { name, loop, count, calls } of LOOPS)
	test(`${name} allocates nothing in a frame`, ALONE, async ({ page }) => {
		await page.goto('air-frame-loop.html?threads=off');
		// The page runs the sketch on its own thread, so the loops are functions there.
		const result = await pageResult<{ loops?: string[] }>(page, 120_000);
		expect(result.loops).toContain(loop);
		expect(await placesByFrame(page, loop, COUNTED)).toEqual([]);
		// The add-ons run a TypeScript form where a module does not load, which makes no garbage.
		expect(await calledInModule(page, loop, count)).toEqual(calls);
	});
