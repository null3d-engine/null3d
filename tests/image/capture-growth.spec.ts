// A page takes pictures back to back while the scene grows, and each growth comes in a frame that
// also makes the frame's textures again. A picture may then show that frame before the screen does,
// so the buffers that the frame makes longer must be made for the picture. The ?replay-delay=
// switch makes the thread that draws replay each list late, so the next frame is recorded by the
// time the picture is taken. Every picture must show a whole stage of the scene, in order, and the
// GPU must refuse nothing.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface GrowthResult {
	error?: string;
	pictures: number;
	different: number;
	/** Each picture as the number of the first one like it. */
	sequence: string;
	stages: number;
	failures: string[];
}

/** The thread that draws waits this long before each replay: far longer than a step. */
const REPLAY_DELAY_MS = 50;

for (const [name, query] of [
	['webgpu', 'gpu=webgpu'],
	['webgpu with the draws culled on the CPU', 'gpu=webgpu&direct=on'],
	['compat', 'gpu=compat'],
	['webgl2', 'gpu=webgl2'],
])
	test(`pictures taken while the scene grows show whole stages, on ${name}`, async ({ page }) => {
		await page.goto(`capture-growth.html?${query}&replay-delay=${REPLAY_DELAY_MS}`);
		const result = await pageResult<GrowthResult>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.pictures).toBeGreaterThan(result.stages);
		const shown = result.sequence.split(',').map(Number);
		expect(shown, result.sequence).toEqual(shown.toSorted((a, b) => a - b));
		expect(result.different, result.sequence).toBe(result.stages);
	});
