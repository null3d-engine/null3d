// The bounce light's verdict moves compatibility mode between the 8-bit path with MSAA and HDR
// color with FXAA during play, as a room's only light turns on and off, on a page that asks for MSAA
// (D-499). A move to the
// 8-bit path drops the HDR targets, and a move back makes them again on the ids they held. Every
// step must reach its anti-aliasing, and no frame across the moves may fail: a bind group that read
// a dropped texture's view would hand the GPU a destroyed texture, which it rejects as E1305.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface VerdictFlipResult {
	error?: string;
	tier: string;
	reached: string[];
	captured: number;
	failures: string[];
}

test('the verdict moves compatibility mode to HDR color and back twice with no failure', async ({
	page,
}) => {
	test.setTimeout(300_000);
	await page.goto('verdict-flip.html?gpu=compat&preset=medium&aa=msaa');
	const result = await pageResult<VerdictFlipResult>(page, 280_000);
	console.log(`verdict flip: ${JSON.stringify(result)}`);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	expect(result.tier).toBe('webgpu-compat');
	expect(result.reached).toEqual(['msaa', 'fxaa', 'msaa', 'fxaa', 'msaa']);
	expect(result.captured).toBe(12);
});
