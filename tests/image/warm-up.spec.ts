// Pipelines build before play and never during it: a scene of ten pipelines warms up in its setup,
// and an object added during play waits for its warm-up before it shows. The first frame builds the
// pipelines that it draws with, and skips no draw of an object in view; the engine's others build
// behind it, before play. On every GPU tier and in every thread mode, and on WebGL2 without
// background compiles and without Atomics.waitAsync too.
import { expect, test } from '@playwright/test';
import { ENGINE_MODES, THREADED_MODES } from '../lib/engine-checks.ts';
import { pageResult, pageResultWhileProgressing } from '../lib/page-result.ts';
import { type WarmUpResult, warmUpProblems } from '../lib/warm-up-checks.ts';
import { restoreWaitAsync, withoutWaitAsync } from '../lib/without-wait-async.ts';

const TIERS = [
	{ name: 'webgpu', tier: 'webgpu', gpu: 'webgpu', query: 'gpu=webgpu' },
	{ name: 'webgpu-compat', tier: 'webgpu-compat', gpu: 'webgpu', query: 'gpu=compat' },
	{ name: 'webgl2', tier: 'webgl2', gpu: 'webgl2', query: 'gpu=webgl2' },
	{
		name: 'webgl2 without background compiles',
		tier: 'webgl2',
		gpu: 'webgl2',
		query: 'gpu=webgl2&compile=wait',
	},
] as const;

/** The longest wait for a new step of the page's trail. */
const STALL_MS = 30_000;
/**
 * The longest wait for the page's result, however long it goes on noting steps. The test's own
 * time limit holds it, the page's load and the checks after it.
 */
const RESULT_LIMIT_MS = 3 * STALL_MS;

for (const { name, tier, gpu, query } of TIERS)
	for (const mode of ENGINE_MODES)
		test(`the first frame builds its own pipelines and play builds none on ${name}, ${mode.name}`, async ({
			page,
		}) => {
			test.setTimeout(test.info().timeout + RESULT_LIMIT_MS);
			await page.goto(`warm-up.html?${query}&${mode.query}&check=fresh&builds=fresh`);
			// A slow GPU can still compile a calibration's switch after its end, and the page waits for
			// those builds, so it gets more time while its steps go on.
			const result = await pageResultWhileProgressing<WarmUpResult & { error?: string }>(
				page,
				STALL_MS,
				RESULT_LIMIT_MS,
			);
			expect(result.error).toBeUndefined();
			expect(result.tier).toBe(tier);
			// The page measures a fresh check, so a reused result means it took a stored one.
			expect(result.reusedCheck).toBe(false);
			expect(warmUpProblems(result, gpu)).toEqual([]);
		});

// A warm-up waits for the thread that draws to build its pipelines. In a browser without
// Atomics.waitAsync, that thread's wake messages end the wait.
for (const mode of THREADED_MODES)
	test(`warm-ups end without Atomics.waitAsync, ${mode.name}`, async ({ page }) => {
		await withoutWaitAsync(page);
		await page.goto(`warm-up.html?gpu=webgl2&${mode.query}&check=fresh&builds=fresh`);
		const result = await pageResult<WarmUpResult & { error?: string }>(page, 30_000);
		restoreWaitAsync(page);
		expect(result.error).toBeUndefined();
		expect(result.reusedCheck).toBe(false);
		expect(warmUpProblems(result, 'webgl2')).toEqual([]);
	});
