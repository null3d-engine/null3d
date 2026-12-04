// Three levels of detail that the asset tool optimized in one run name one texture set. Loaded
// together, they hold the same three textures, so the texture memory with three levels is the
// memory with one. The textures stay while any level holds them and free with the last one.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Figures {
	memoryBytes: number;
	decodedBytes: number;
}

interface Result {
	error?: string;
	recorded: {
		one: Figures & { textures: { width: number; height: number; format: string; bytes: number }[] };
		three: Figures & { distinct: number; perLevel: number[]; same: boolean };
		lastLevel: { decodedBytes: number; live: boolean };
		none: { decodedBytes: number; live: boolean };
	};
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`models that name one texture set share its textures, on ${gpu}`, async ({ page }) => {
		test.setTimeout(120_000);
		await page.goto(`shared-textures.html?gpu=${gpu}`);
		const result = await pageResult<Result>(page, 90_000);
		expect(result.error).toBeUndefined();
		const { one, three, lastLevel, none } = result.recorded;
		const set = one.textures.reduce((sum, texture) => sum + texture.bytes, 0);
		console.log(
			`${gpu}: one level ${one.memoryBytes} bytes resident (${one.decodedBytes} decoded), three levels ${three.memoryBytes} (${three.decodedBytes}); the set's textures ${one.textures.map((t) => `${t.width}x${t.height} ${t.format} ${t.bytes}`).join(', ')}`,
		);
		// Base color, normal map and metal-rough map.
		expect(one.textures).toHaveLength(3);
		expect(one.decodedBytes).toBe(set);
		expect(three.perLevel).toEqual([3, 3, 3]);
		expect(three.distinct).toBe(3);
		expect(three.same).toBe(true);
		expect(three.decodedBytes).toBe(one.decodedBytes);
		expect(three.memoryBytes).toBe(one.memoryBytes);
		// Two levels gone, the last one still holds the set.
		expect(lastLevel).toEqual({ decodedBytes: set, live: true });
		expect(none).toEqual({ decodedBytes: 0, live: false });
	});
}
