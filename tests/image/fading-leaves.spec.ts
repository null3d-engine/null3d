// The driver builds the plants' shader that cuts out and fades leaves, and the page that phones run
// for it finds that build.
import { expect, test } from '@playwright/test';
import { type FadingLeavesResult, fadingLeavesProblems } from '../lib/fading-leaves.ts';
import { pageResult } from '../lib/page-result.ts';

/** The longest wait for the page's result, which holds a cold compile of the plants' material. */
const PAGE_MS = 120_000;

test('the fading-leaves page says that this driver accepts the shader of fading leaves', async ({
	page,
}) => {
	// The wait for the page must fit inside the test's own limit, beside the page's opening.
	test.setTimeout(PAGE_MS + 30_000);
	await page.goto('fading-leaves.html?gpu=webgpu&preset=low&render=main');
	const result = await pageResult<FadingLeavesResult & { error?: string }>(page, PAGE_MS);
	expect(result.error).toBeUndefined();
	expect(fadingLeavesProblems(result)).toEqual([]);
	expect(result.answer).toBe('accepted');
});
