// Three levels of detail that the asset tool optimized in one run name one texture set. Loaded
// together, they hold the same three textures, so engine.measure() reports the texture memory of
// one set with three levels, as with one. The set stays while any level holds it and frees with
// the last one.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** The texture memory figures of engine.measure() that the test reads. */
interface Figures {
	usedBytes: number;
	residentBytes: number;
}

interface Step<T> {
	recorded: T;
	figures: Figures;
}

interface Result {
	error?: string;
	before: Figures;
	one: Step<{ textures: { width: number; height: number; format: string; bytes: number }[] }>;
	three: Step<{ distinct: number; perLevel: number[]; same: boolean }>;
	twoGone: Step<{ live: boolean }>;
	allGone: Step<{ live: boolean }>;
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`models that name one texture set share its textures, on ${gpu}`, async ({ page }) => {
		test.setTimeout(120_000);
		await page.goto(`shared-textures.html?gpu=${gpu}`);
		const result = await pageResult<Result>(page, 90_000);
		expect(result.error).toBeUndefined();
		const { before, one, three, twoGone, allGone } = result;
		const set = one.recorded.textures.reduce((sum, texture) => sum + texture.bytes, 0);
		const used = (step: Step<unknown>) => step.figures.usedBytes - before.usedBytes;
		console.log(
			`${gpu}: one level ${used(one)} bytes used (${one.figures.residentBytes} resident), three levels ${used(three)} (${three.figures.residentBytes}); the set's textures ${one.recorded.textures.map((t) => `${t.width}x${t.height} ${t.format} ${t.bytes}`).join(', ')}`,
		);
		// Base color, normal map and metal-rough map.
		expect(one.recorded.textures).toHaveLength(3);
		expect(three.recorded).toEqual({ distinct: 3, perLevel: [3, 3, 3], same: true });
		expect(used(three)).toBe(used(one));
		expect(three.figures.residentBytes).toBe(one.figures.residentBytes);
		// Two levels gone, the last one still holds the set.
		expect(twoGone.recorded.live).toBe(true);
		expect(used(twoGone)).toBe(used(one));
		// The last level takes the set with it. What stays is the white texture of one texel that
		// the engine makes once a material first needs it, and keeps.
		expect(allGone.recorded.live).toBe(false);
		expect(used(one) - used(allGone)).toBe(set);
		expect(used(allGone)).toBeLessThanOrEqual(4);
	});
}
