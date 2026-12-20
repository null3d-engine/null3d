// The driver builds the plants' shader that cuts out and fades leaves, and the page that phones run
// for it finds that build.
import { expect, test } from '@playwright/test';
import { type FadingLeavesResult, fadingLeavesProblems } from '../lib/fading-leaves.ts';
import { pageResult } from '../lib/page-result.ts';

test('the fading-leaves page says that this driver accepts the shader of fading leaves', async ({
	page,
}) => {
	await page.goto('fading-leaves.html?gpu=webgpu&preset=low&render=main');
	const result = await pageResult<FadingLeavesResult & { error?: string }>(page, 120_000);
	expect(result.error).toBeUndefined();
	expect(fadingLeavesProblems(result)).toEqual([]);
	expect(result.answer).toBe('accepted');
});
