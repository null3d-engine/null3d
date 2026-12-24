// Writes into a data texture that the GPU may still read go through a buffer on WebGL2, whose bytes
// all go in before the first copy. Each command must still find what the draw list wrote before it.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test('each read of a rewritten data texture finds the write before it, on webgl2', async ({
	page,
}) => {
	await page.goto('texture-rewrites.html');
	const result = await pageResult<{
		error?: string;
		expected: number[];
		found: number[];
		glError: number;
	}>(page, 60_000);
	expect(result.error).toBeUndefined();
	expect(result.glError).toBe(0);
	expect(result.expected.length).toBeGreaterThan(0);
	expect(result.found).toEqual(result.expected);
});
